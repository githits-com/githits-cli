// PARITY TEST — enforces rule IDs from docs/implementation/mcp-cli-parity.md:
//   PARITY-JSON-KEYS       CLI --json output and MCP text payload parse to
//                          deepEqual JSON objects for equivalent inputs.
//   PARITY-ERROR-ENVELOPE  Both surfaces emit { error, code, retryable,
//                          details? } on every error path; MCP error text is
//                          always valid JSON.
//
// Assertion policy:
//   - Service-sourced success and error fixtures use `toEqual`: both
//     surfaces route through the same classifier / envelope builder,
//     so backend facts match; recovery actions use native surface syntax.
//   - `INVALID_ARGUMENT` fixture uses `toMatchObject`: both surfaces
//     parse the canonical compact target and run the shared builder,
//     including the tool-local availability predicate. Same envelope
//     shape, potentially surface-specific error text.
//
// Coverage includes direct-only defaults, transitive parity, filter/error
// envelopes, and permissive validation cases.

import { describe, expect, it, mock, spyOn } from "bun:test";
import { stripVTControlCharacters } from "node:util";
import type {
  PackageIntelligenceService,
  VulnerabilityCoverageGap,
  VulnerabilityReport,
} from "@githits/core-internal";
import {
  PackageIntelligenceBackendError,
  PackageIntelligenceServiceImpl,
  PackageIntelligenceTargetNotFoundError,
  PackageIntelligenceVersionNotFoundError,
} from "@githits/core-internal";
import unsupportedZig from "../../crates/githits-api/tests/fixtures/unsupported-zig-vulnerability.json";
import { verifiedPaths } from "../../packages/core-internal/src/services/upgrade-path-test-helpers.js";
import {
  type PkgVulnsCommandDependencies,
  pkgVulnsAction,
} from "../commands/pkg/vulns.js";
import {
  createMockPackageIntelligenceService,
  createMockTokenProvider,
  defaultVulnerabilityReport,
} from "../services/test-helpers.js";
import {
  createParityMcpTool,
  isProcessExitSentinel,
} from "./parity-test-helpers.js";

function cliDeps(
  overrides: Partial<PkgVulnsCommandDependencies> = {},
): PkgVulnsCommandDependencies {
  return {
    packageIntelligenceService: createMockPackageIntelligenceService(),
    codeNavigationUrl: "https://pkgseer.dev",
    hasValidToken: true,
    mcpUrl: "https://mcp.example.com",
    ...overrides,
  };
}

async function cliJson(
  spec: string,
  options: Parameters<typeof pkgVulnsAction>[1] = {},
  deps: PkgVulnsCommandDependencies = cliDeps(),
): Promise<unknown> {
  const logSpy = spyOn(console, "log").mockImplementation(() => {});
  const errSpy = spyOn(console, "error").mockImplementation(() => {});
  const exitSpy = spyOn(process, "exit").mockImplementation(() => {
    throw new Error("process.exit");
  });
  try {
    try {
      await pkgVulnsAction(spec, { ...options, json: true }, deps);
    } catch (error) {
      if (!isProcessExitSentinel(error)) throw error;
    }
    const fromLog = logSpy.mock.calls[0]?.[0] as string | undefined;
    const fromErr = errSpy.mock.calls[0]?.[0] as string | undefined;
    const raw = fromLog ?? fromErr;
    return raw ? JSON.parse(raw) : undefined;
  } finally {
    logSpy.mockRestore();
    errSpy.mockRestore();
    exitSpy.mockRestore();
  }
}

async function mcpJson(
  args: {
    target: string;
    min_severity?: string;
    advisory_scope?: string;
    include_withdrawn?: boolean;
    include_transitive?: boolean;
    details?: boolean;
  },
  packageVulnerabilitiesMock?: PackageIntelligenceService["packageVulnerabilities"],
): Promise<{ json: unknown; isError: boolean | undefined }> {
  const service = createMockPackageIntelligenceService(
    packageVulnerabilitiesMock
      ? { packageVulnerabilities: packageVulnerabilitiesMock }
      : {},
  );
  const tool = createParityMcpTool("pkg_vulns", {
    packageIntelligenceService: service,
  });
  const result = await tool.handler({ ...args, format: "json" }, {});
  const text = result.content[0]?.text ?? "";
  return { json: JSON.parse(text), isError: result.isError };
}

function zeroVulnsReport(): VulnerabilityReport {
  return {
    package: { name: "clean", registry: "NPM", version: "1.0.0" },
    security: {
      affectedVulnerabilityCount: 0,
      nonAffectingVulnerabilityCount: 0,
      allVulnerabilityCount: 0,
      currentVersionAffected: false,
      upgradePaths: [],
      vulnerabilities: [],
    },
  };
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

describe("package_vulnerabilities parity", () => {
  it("uses identical non-affecting wording in CLI and MCP text", async () => {
    const report = transitiveVulnerabilityReport();
    report.security = {
      affectedVulnerabilityCount: 1,
      nonAffectingVulnerabilityCount: 1,
      allVulnerabilityCount: 2,
      currentVersionAffected: true,
      vulnerabilities: [
        {
          osvId: "GHSA-direct-fixed",
          affectsInspectedVersion: false,
          assessmentStatus: "NON_AFFECTING",
        },
      ],
    };
    const audit = report.transitive!;
    audit.advisoryScope = "NON_AFFECTING";
    audit.affectedCount = 0;
    audit.nonAffectingCount = 1;
    const pkg = audit.packages[0]!;
    pkg.affectedCount = 0;
    pkg.nonAffectingCount = 1;
    const occurrence = pkg.occurrences[0]!;
    occurrence.affectsResolvedVersion = false;
    occurrence.assessmentStatus = "NON_AFFECTING";
    occurrence.matchedAffectedVersionRanges = [];
    occurrence.fixVersionsAboveResolved = [];
    delete occurrence.nearestFixedVersion;
    const service = createMockPackageIntelligenceService({
      packageVulnerabilities: mock(() => Promise.resolve(report)),
    });
    const writes: string[] = [];
    const writeSpy = spyOn(process.stdout, "write").mockImplementation(
      (chunk) => {
        writes.push(String(chunk));
        return true;
      },
    );
    let cli: string;
    try {
      await pkgVulnsAction(
        "npm:express",
        { scope: "non_affecting", transitive: true, verbose: true },
        cliDeps({ packageIntelligenceService: service }),
      );
      cli = stripVTControlCharacters(writes.join(""));
    } finally {
      writeSpy.mockRestore();
    }
    const tool = createParityMcpTool("pkg_vulns", {
      packageIntelligenceService: service,
    });
    const result = await tool.handler(
      {
        target: "npm:express",
        advisory_scope: "non_affecting",
        include_transitive: true,
        verbose: true,
      },
      {},
    );
    const mcp = result.content[0]?.text ?? "";
    expect(result.isError).toBeUndefined();
    expect(cli.split("Use --details")[0]!.replace(/\s+/g, " ").trim()).toBe(
      mcp.split("Use details=true")[0]!.replace(/\s+/g, " ").trim(),
    );
    expect(cli).toContain("--details");
    expect(mcp).toContain("details=true");
    expect(mcp).not.toContain("githits vulns");
    for (const text of [cli, mcp]) {
      expect(text).toContain("Scope   non-affecting advisories only");
      expect(text).toContain("showing 1 non-affecting advisory\n");
      expect(text).not.toContain("that do not affect this version");
      expect(text).toContain("1 non-affecting advisory occurrence");
      expect(text.match(/\[non-affecting\]/g)).toHaveLength(2);
      expect(text).not.toContain("historical");
    }
  });

  it.each([false, true])(
    "Pub advisory outcomes preserve evidence (affected=%s)",
    async (affected) => {
      const report = zeroVulnsReport();
      report.package = {
        registry: "PUB",
        name: "Synthetic_Pub",
        version: "1.2.3+build.7",
      };
      if (affected) {
        report.security = {
          nonAffectingVulnerabilityCount: 0,
          upgradePaths: [],
          affectedVulnerabilityCount: 1,
          allVulnerabilityCount: 1,
          currentVersionAffected: true,
          vulnerabilities: [
            {
              osvId: "PUB-TEST-0001",
              summary: "Synthetic advisory",
              severityScore: 7.5,
            },
          ],
        };
      }
      const packageVulnerabilities = mock(
        (
          _params?: Parameters<
            PackageIntelligenceService["packageVulnerabilities"]
          >[0],
        ) => Promise.resolve(report),
      );
      const cli = await cliJson(
        "pub:Synthetic_Pub@1.2.3+build.7",
        {},
        cliDeps({
          packageIntelligenceService: createMockPackageIntelligenceService({
            packageVulnerabilities,
          }),
        }),
      );
      const { json, isError } = await mcpJson(
        { target: "pub:Synthetic_Pub@1.2.3+build.7" },
        packageVulnerabilities,
      );
      expect(isError).toBeUndefined();
      expect(cli).toEqual(json);
      expect(json).toMatchObject({
        registry: "pub",
        name: "Synthetic_Pub",
        version: "1.2.3+build.7",
        summary: { total: affected ? 1 : 0 },
      });
      expect(packageVulnerabilities.mock.calls).toHaveLength(2);
      for (const [params] of packageVulnerabilities.mock.calls)
        expect(params).toMatchObject({
          registry: "PUB",
          packageName: "Synthetic_Pub",
          version: "1.2.3+build.7",
        });
      if (affected) expect(JSON.stringify(json)).toContain("PUB-TEST-0001");
    },
  );

  it("preserves an exact vcpkg revision, filters and partial coverage across CLI and MCP", async () => {
    const target = "vcpkg:openssl@3.6.1#2";
    const report: VulnerabilityReport = {
      package: { registry: "VCPKG", name: "openssl", version: "3.6.1#2" },
      security: {
        assessmentStatus: "AFFECTED",
        assessmentComplete: false,
        assessmentReasons: ["UNSUPPORTED_NATIVE_CORPUS"],
        affectedVulnerabilityCount: 1,
        nonAffectingVulnerabilityCount: 0,
        allVulnerabilityCount: 1,
        currentVersionAffected: true,
        vulnerabilities: [
          {
            osvId: "GHSA-example-port",
            aliases: ["CVE-example"],
            affectsInspectedVersion: true,
            fixedInVersions: ["3.6.1#3"],
          },
        ],
      },
    };
    const packageVulnerabilities = mock(
      (
        _params: Parameters<
          PackageIntelligenceService["packageVulnerabilities"]
        >[0],
      ) => Promise.resolve(report),
    );
    const service = createMockPackageIntelligenceService({
      packageVulnerabilities,
    });
    const cli = await cliJson(
      target,
      { severity: "high", scope: "all", includeWithdrawn: true },
      cliDeps({ packageIntelligenceService: service }),
    );
    const { json, isError } = await mcpJson(
      {
        target,
        min_severity: "high",
        advisory_scope: "all",
        include_withdrawn: true,
      },
      packageVulnerabilities,
    );
    expect(isError).toBeUndefined();
    expect(cli).toEqual(json);
    expect(json).toMatchObject({
      registry: "vcpkg",
      name: "openssl",
      version: "3.6.1#2",
      summary: {
        total: 1,
        assessmentStatus: "AFFECTED",
        assessmentComplete: false,
        assessmentReasons: ["UNSUPPORTED_NATIVE_CORPUS"],
      },
      filter: {
        minSeverity: "high",
        advisoryScope: "all",
        includeWithdrawn: true,
      },
      advisories: [{ id: "GHSA-example-port", fixedIn: ["3.6.1#3"] }],
    });
    expect(packageVulnerabilities.mock.calls).toHaveLength(2);
    for (const [params] of packageVulnerabilities.mock.calls)
      expect(params).toMatchObject({
        registry: "VCPKG",
        packageName: "openssl",
        version: "3.6.1#2",
        minSeverity: 7,
        advisoryScope: "ALL",
        includeWithdrawn: true,
      });

    const tool = createParityMcpTool("pkg_vulns", {
      packageIntelligenceService: service,
    });
    const result = await tool.handler({ target }, {});
    const text = (result.content[0]?.text ?? "").replace(/\s+/g, " ");
    expect(result.isError).toBeUndefined();
    expect(text).toContain("GHSA-example-port");
    expect(text).toContain("3.6.1#3");
    expect(text).toContain(
      "Advisory corpus coverage is incomplete for this registry",
    );
  });

  it("rejects vcpkg transitive analysis across CLI and MCP before service calls", async () => {
    const target = "vcpkg:openssl@3.6.1#2";
    const packageVulnerabilities = mock(() =>
      Promise.resolve(zeroVulnsReport()),
    );
    const cli = await cliJson(
      target,
      { transitive: true },
      cliDeps({
        packageIntelligenceService: createMockPackageIntelligenceService({
          packageVulnerabilities,
        }),
      }),
    );
    const { json, isError } = await mcpJson(
      { target, include_transitive: true },
      packageVulnerabilities,
    );
    expect(isError).toBe(true);
    expect(cli).toEqual(json);
    expect(json).toMatchObject({
      code: "INVALID_ARGUMENT",
      error: expect.stringContaining(
        "Transitive vulnerability analysis is unavailable for vcpkg.",
      ),
    });
    expect(packageVulnerabilities).not.toHaveBeenCalled();
  });

  it("PARITY-JSON-KEYS: happy path CLI === MCP", async () => {
    const packageVulnerabilities = mock(
      (
        _params?: Parameters<
          PackageIntelligenceService["packageVulnerabilities"]
        >[0],
      ) => Promise.resolve(defaultVulnerabilityReport),
    );
    const service = createMockPackageIntelligenceService({
      packageVulnerabilities: packageVulnerabilities as never,
    });
    const cli = await cliJson(
      "npm:express",
      {},
      cliDeps({ packageIntelligenceService: service }),
    );
    const { json, isError } = await mcpJson(
      { target: "npm:express" },
      packageVulnerabilities,
    );
    expect(isError).toBeUndefined();
    expect(packageVulnerabilities).toHaveBeenCalledTimes(2);
    expect(packageVulnerabilities.mock.calls).toEqual([
      [
        {
          registry: "NPM",
          packageName: "express",
          version: undefined,
          minSeverity: undefined,
          includeWithdrawn: undefined,
          includeTransitive: undefined,
          advisoryScope: undefined,
          includeTransitiveAdvisoryDetails: true,
          bundledGuidanceView: "json",
          includeVulnerabilityEvidence: false,
          compactJson: true,
          compactEvidence: true,
        },
      ],
      [
        {
          registry: "NPM",
          packageName: "express",
          version: undefined,
          minSeverity: undefined,
          includeWithdrawn: undefined,
          includeTransitive: undefined,
          advisoryScope: undefined,
          includeTransitiveAdvisoryDetails: true,
          bundledGuidanceView: "json",
          includeVulnerabilityEvidence: false,
          compactJson: true,
          compactEvidence: true,
        },
      ],
    ]);
    expect(cli).toEqual(json);
  });

  it("PARITY-JSON-KEYS: scoped pinned target CLI === MCP", async () => {
    const packageVulnerabilities = mock(
      (
        _params?: Parameters<
          PackageIntelligenceService["packageVulnerabilities"]
        >[0],
      ) => Promise.resolve(defaultVulnerabilityReport),
    );
    const service = createMockPackageIntelligenceService({
      packageVulnerabilities: packageVulnerabilities as never,
    });
    const cli = await cliJson(
      "NPM:@types/node@22.0.0",
      {},
      cliDeps({ packageIntelligenceService: service }),
    );
    const { json, isError } = await mcpJson(
      { target: "NPM:@types/node@22.0.0" },
      packageVulnerabilities,
    );

    expect(isError).toBeUndefined();
    expect(packageVulnerabilities).toHaveBeenCalledTimes(2);
    expect(packageVulnerabilities.mock.calls).toEqual([
      [
        {
          registry: "NPM",
          packageName: "@types/node",
          version: "22.0.0",
          minSeverity: undefined,
          includeWithdrawn: undefined,
          includeTransitive: undefined,
          advisoryScope: undefined,
          includeTransitiveAdvisoryDetails: true,
          bundledGuidanceView: "json",
          includeVulnerabilityEvidence: false,
          compactJson: true,
          compactEvidence: true,
        },
      ],
      [
        {
          registry: "NPM",
          packageName: "@types/node",
          version: "22.0.0",
          minSeverity: undefined,
          includeWithdrawn: undefined,
          includeTransitive: undefined,
          advisoryScope: undefined,
          includeTransitiveAdvisoryDetails: true,
          bundledGuidanceView: "json",
          includeVulnerabilityEvidence: false,
          compactJson: true,
          compactEvidence: true,
        },
      ],
    ]);
    expect(cli).toEqual(json);
  });

  it.each([undefined, false] as const)(
    "PARITY-DIRECT-DEFAULT: transitive=%s keeps direct-only JSON and service params aligned",
    async (transitive) => {
      const cliFn = mock(() => Promise.resolve(defaultVulnerabilityReport));
      const cli = await cliJson(
        "npm:express",
        transitive === undefined ? {} : { transitive },
        cliDeps({
          packageIntelligenceService: createMockPackageIntelligenceService({
            packageVulnerabilities: cliFn as never,
          }),
        }),
      );
      const mcpFn = mock(() => Promise.resolve(defaultVulnerabilityReport));
      const { json, isError } = await mcpJson(
        {
          target: "npm:express",
          ...(transitive === undefined
            ? {}
            : { include_transitive: transitive }),
        },
        mcpFn as never,
      );
      expect(isError).toBeUndefined();
      expect(cli).toEqual(json);
      expect(
        (
          cliFn.mock.calls as unknown as Array<[Record<string, unknown>]>
        )[0]?.[0].includeTransitive,
      ).toBe(transitive);
      expect(
        (
          mcpFn.mock.calls as unknown as Array<[Record<string, unknown>]>
        )[0]?.[0].includeTransitive,
      ).toBe(transitive);
      expect((cli as { transitive?: unknown }).transitive).toBeUndefined();
    },
  );

  it("PARITY-TRANSITIVE: CLI and MCP deep-equal complete audits with shared scope semantics", async () => {
    const report = transitiveVulnerabilityReport();
    if (report.transitive) report.transitive.advisoryScope = "ALL";
    const cliFn = mock(() => Promise.resolve(report));
    const cli = await cliJson(
      "npm:express",
      {
        severity: "HIGH",
        scope: "all",
        includeWithdrawn: true,
        transitive: true,
      },
      cliDeps({
        packageIntelligenceService: createMockPackageIntelligenceService({
          packageVulnerabilities: cliFn as never,
        }),
      }),
    );
    const mcpFn = mock(() => Promise.resolve(report));
    const { json, isError } = await mcpJson(
      {
        target: "npm:express",
        min_severity: "HIGH",
        advisory_scope: "all",
        include_withdrawn: true,
        include_transitive: true,
      },
      mcpFn as never,
    );
    expect(isError).toBeUndefined();
    expect(cli).toEqual(json);
    expect((cli as { transitive?: unknown }).transitive).toBeDefined();
    expect((cli as { filter?: unknown }).filter).toEqual({
      minSeverity: "high",
      advisoryScope: "all",
      includeWithdrawn: true,
    });
    expect(
      (cliFn.mock.calls as unknown as Array<[Record<string, unknown>]>)[0]?.[0]
        .includeTransitive,
    ).toBe(true);
    expect(
      (mcpFn.mock.calls as unknown as Array<[Record<string, unknown>]>)[0]?.[0]
        .includeTransitive,
    ).toBe(true);
  });

  it("PARITY-JSON-KEYS: include_withdrawn filter echo CLI === MCP", async () => {
    const fn = mock(() => Promise.resolve(defaultVulnerabilityReport));
    const cli = await cliJson(
      "npm:express",
      { includeWithdrawn: true },
      cliDeps({
        packageIntelligenceService: createMockPackageIntelligenceService({
          packageVulnerabilities: fn as never,
        }),
      }),
    );
    const { json } = await mcpJson(
      { target: "npm:express", include_withdrawn: true },
      fn as never,
    );
    expect(cli).toEqual(json);
    expect((cli as { filter?: unknown }).filter).toEqual({
      includeWithdrawn: true,
    });
  });

  it("PARITY-JSON-KEYS: combined filter echo CLI === MCP", async () => {
    const fn = mock(() => Promise.resolve(defaultVulnerabilityReport));
    const cli = await cliJson(
      "npm:express",
      { severity: "HIGH", includeWithdrawn: true },
      cliDeps({
        packageIntelligenceService: createMockPackageIntelligenceService({
          packageVulnerabilities: fn as never,
        }),
      }),
    );
    const { json } = await mcpJson(
      {
        target: "npm:express",
        min_severity: "HIGH",
        include_withdrawn: true,
      },
      fn as never,
    );
    expect(cli).toEqual(json);
    expect((cli as { filter?: unknown }).filter).toEqual({
      minSeverity: "high",
      includeWithdrawn: true,
    });
  });

  it("PARITY-JSON-KEYS: advisory scope echo CLI === MCP", async () => {
    const historicalReport: VulnerabilityReport = {
      package: { name: "express", registry: "NPM", version: "5.2.1" },
      security: {
        affectedVulnerabilityCount: 0,
        nonAffectingVulnerabilityCount: 1,
        allVulnerabilityCount: 1,
        currentVersionAffected: false,
        upgradePaths: [],
        vulnerabilities: [
          {
            osvId: "GHSA-old-old-old",
            summary: "Old vulnerable range",
            severityScore: 5,
            affectedVersionRanges: ["<5.0.0"],
            affectedVersionRangesCount: 1,
            affectedVersionRangesTruncated: false,
            fixedInVersions: ["5.0.0"],
            affectsInspectedVersion: false,
            matchedAffectedVersionRanges: [],
            duplicateIds: [],
          },
        ],
      },
    };
    const fn = mock(() => Promise.resolve(historicalReport));
    const cli = await cliJson(
      "npm:express",
      { scope: "non_affecting" },
      cliDeps({
        packageIntelligenceService: createMockPackageIntelligenceService({
          packageVulnerabilities: fn as never,
        }),
      }),
    );
    const { json } = await mcpJson(
      {
        target: "npm:express",
        advisory_scope: "non_affecting",
      },
      fn as never,
    );
    expect(cli).toEqual(json);
    expect((cli as { filter?: unknown }).filter).toEqual({
      advisoryScope: "non_affecting",
    });
  });

  it("PARITY-JSON-KEYS: filtered zero response CLI === MCP", async () => {
    const report = zeroVulnsReport();
    const upstreamSupport = {
      product: "Clean",
      line: "1",
      version: "1.0.0",
      scope: "Upstream security fixes",
      status: "END_OF_LIFE",
      endsOn: "2026-04-07",
      stale: false,
      securityEvidence: [
        {
          source: "https://example.org/",
          observedAt: "2026-04-08T00:00:00Z",
          endsOn: "2026-04-07",
          authority: "PUBLISHER",
          method: "MANUAL",
        },
      ],
      gaps: [],
    };
    report.lifecycle = {
      findings: [],
      retainedWarnings: [],
      contentSafety: { filtered: false },
      upstreamSupport,
    };
    const fn = mock(() => Promise.resolve(report));
    const cli = await cliJson(
      "npm:clean",
      { severity: "high" },
      cliDeps({
        packageIntelligenceService: createMockPackageIntelligenceService({
          packageVulnerabilities: fn as never,
        }),
      }),
    );
    const { json } = await mcpJson(
      { target: "npm:clean", min_severity: "high" },
      fn as never,
    );
    expect(cli).toMatchObject({
      summary: { total: 0 },
      lifecycle: { upstreamSupport },
    });
    expect(fn).toHaveBeenCalledTimes(2);
    expect(cli).toEqual(json);
    expect((cli as { filter?: unknown }).filter).toEqual({
      minSeverity: "high",
    });
  });

  it("PARITY-JSON-KEYS: zero-vulns hot path CLI === MCP", async () => {
    const zeroFn = mock(() => Promise.resolve(zeroVulnsReport()));
    const cli = await cliJson(
      "npm:clean",
      {},
      cliDeps({
        packageIntelligenceService: createMockPackageIntelligenceService({
          packageVulnerabilities: zeroFn as never,
        }),
      }),
    );
    const { json } = await mcpJson({ target: "npm:clean" }, zeroFn as never);
    expect(cli).toEqual(json);
  });

  it("PARITY-JSON-KEYS: filtered success CLI === MCP", async () => {
    // Simulate the backend returning a filter-aware count: only the
    // high and critical advisories (2 total) plus the malware one
    // (included because a null severity + isMalicious still counts
    // as malware, not below-threshold) — a filter typically returns
    // just banded advisories above the threshold.
    const sourceAdvisories =
      defaultVulnerabilityReport.security?.vulnerabilities ?? [];
    const critAdvisory = sourceAdvisories[1];
    const highAdvisory = sourceAdvisories[2];
    if (!critAdvisory || !highAdvisory) {
      throw new Error(
        "fixture setup: expected at least 3 advisories in default report",
      );
    }
    const filteredReport: VulnerabilityReport = {
      package: { name: "express", registry: "NPM", version: "4.18.0" },
      security: {
        affectedVulnerabilityCount: 2,
        nonAffectingVulnerabilityCount: 0,
        allVulnerabilityCount: 2,
        currentVersionAffected: true,
        ...verifiedPaths("4.18.2"),
        vulnerabilities: [critAdvisory, highAdvisory],
      },
    };
    const fn = mock(() => Promise.resolve(filteredReport));
    const cli = await cliJson(
      "npm:express",
      { severity: "high" },
      cliDeps({
        packageIntelligenceService: createMockPackageIntelligenceService({
          packageVulnerabilities: fn as never,
        }),
      }),
    );
    const { json } = await mcpJson(
      { target: "npm:express", min_severity: "high" },
      fn as never,
    );
    expect(cli).toEqual(json);
  });

  it("gives the release an advisory names for another build of it in text and JSON on both surfaces", async () => {
    const target = "npm:express@4.18.0";
    const paths = verifiedPaths(
      { version: "4.18.2.a", sourceNamedVersion: "4.18.2.b" },
      { version: "5.0.0.a", sourceNamedVersion: "5.0.0.b" },
    );
    const report = structuredClone(defaultVulnerabilityReport);
    Object.assign(report.security ?? {}, paths);
    const service = createMockPackageIntelligenceService({
      packageVulnerabilities: async () => report,
    });
    const deps = cliDeps({ packageIntelligenceService: service });
    const cli = await cliJson(target, {}, deps);
    const { json } = await mcpJson({ target }, async () => report);
    expect(cli).toEqual(json);
    expect(cli).toMatchObject(paths);
    for (const verbose of [false, true]) {
      const writes: string[] = [];
      const previousExitCode = process.exitCode;
      const spy = spyOn(process.stdout, "write").mockImplementation((chunk) => {
        writes.push(String(chunk));
        return true;
      });
      try {
        await pkgVulnsAction(target, { verbose }, deps);
      } finally {
        spy.mockRestore();
        process.exitCode = previousExitCode;
      }
      const mcp = await createParityMcpTool("pkg_vulns", {
        packageIntelligenceService: service,
      }).handler({ target, verbose }, {});
      for (const output of [writes.join(""), mcp.content[0]?.text ?? ""])
        expect(stripVTControlCharacters(output).replace(/\s+/g, " ")).toMatch(
          /Upgrade to 4\.18\.2\.a or 5\.0\.0\.a fixes [^;]*; 4\.18\.2\.b and 5\.0\.0\.b, other builds of the same releases, are each named by an advisory\./,
        );
    }
  });

  it("PARITY-JSON-KEYS: versioned success (caller and backend match) CLI === MCP", async () => {
    const fn = mock(() => Promise.resolve(defaultVulnerabilityReport));
    const cli = await cliJson(
      "npm:express@4.18.0",
      {},
      cliDeps({
        packageIntelligenceService: createMockPackageIntelligenceService({
          packageVulnerabilities: fn as never,
        }),
      }),
    );
    const { json } = await mcpJson(
      { target: "npm:express@4.18.0" },
      fn as never,
    );
    expect(cli).toEqual(json);
    // Both surfaces should omit requestedVersion.
    expect(
      (cli as { requestedVersion?: string }).requestedVersion,
    ).toBeUndefined();
  });

  it("PARITY-JSON-KEYS: versioned real diff surfaces requestedVersion on both surfaces", async () => {
    // Fixture where the backend resolves a "4.17" tag to concrete
    // "4.17.2"; the requestedVersion echoes the caller's input.
    const resolvedReport: VulnerabilityReport = {
      package: { name: "express", registry: "NPM", version: "4.17.2" },
      security: {
        affectedVulnerabilityCount: 0,
        nonAffectingVulnerabilityCount: 0,
        allVulnerabilityCount: 0,
        currentVersionAffected: false,
        upgradePaths: [],
        vulnerabilities: [],
      },
    };
    const fn = mock(() => Promise.resolve(resolvedReport));
    const cli = await cliJson(
      "npm:express@4.17",
      {},
      cliDeps({
        packageIntelligenceService: createMockPackageIntelligenceService({
          packageVulnerabilities: fn as never,
        }),
      }),
    );
    const { json } = await mcpJson({ target: "npm:express@4.17" }, fn as never);
    expect(cli).toEqual(json);
    expect((cli as { requestedVersion?: string }).requestedVersion).toBe(
      "4.17",
    );
  });

  it("PARITY-ERROR-ENVELOPE: NOT_FOUND CLI === MCP", async () => {
    const error = new PackageIntelligenceTargetNotFoundError(
      "Package 'npm:ghost' not found.",
    );
    const fn = mock(() => Promise.reject(error));
    const cli = await cliJson(
      "npm:ghost",
      {},
      cliDeps({
        packageIntelligenceService: createMockPackageIntelligenceService({
          packageVulnerabilities: fn as never,
        }),
      }),
    );
    const { json, isError } = await mcpJson(
      { target: "npm:ghost" },
      fn as never,
    );
    expect(isError).toBe(true);
    expect(cli).toEqual(json);
    expect(cli).toEqual({
      error: "Package 'npm:ghost' not found.",
      code: "NOT_FOUND",
      retryable: false,
    });
  });

  it("PARITY-ERROR-ENVELOPE: VERSION_NOT_FOUND shares facts with native actions", async () => {
    const previousArgv = process.argv;
    process.argv = [
      "bun",
      "src/cli.ts",
      "pkg",
      "vulns",
      "npm:express@99.0.0",
      "--json",
    ];
    try {
      const error = new PackageIntelligenceVersionNotFoundError(
        "Version 99.0.0 not found",
        "npm:express",
        "99.0.0",
        ["4.18.2", "4.18.1"],
      );
      const fn = mock(() => Promise.reject(error));
      const cli = await cliJson(
        "npm:express@99.0.0",
        {},
        cliDeps({
          packageIntelligenceService: createMockPackageIntelligenceService({
            packageVulnerabilities: fn as never,
          }),
        }),
      );
      const { json } = await mcpJson(
        { target: "npm:express@99.0.0" },
        fn as never,
      );
      const envelope = json as {
        details: { action: string; [key: string]: unknown };
        [key: string]: unknown;
      };
      expect(envelope.details.action).toBe(
        'Retry pkg_vulns with target="npm:express@4.18.2".',
      );
      const cliEnvelope = cli as typeof envelope;
      expect(cliEnvelope.details.action).toBe(
        "Try: githits pkg vulns npm:express@4.18.2 --json",
      );
      const { action: _mcpAction, ...mcpFacts } = envelope.details;
      const { action: _cliAction, ...cliFacts } = cliEnvelope.details;
      expect({ ...cliEnvelope, details: cliFacts }).toEqual({
        ...envelope,
        details: mcpFacts,
      });
      expect(cli).toMatchObject({
        code: "VERSION_NOT_FOUND",
        retryable: false,
        details: {
          package: "npm:express",
          requestedVersion: "99.0.0",
          availablePackageVersions: ["4.18.2", "4.18.1"],
        },
      });
    } finally {
      process.argv = previousArgv;
    }
  });

  it("PARITY-ERROR-ENVELOPE: BACKEND_ERROR (TIMEOUT) CLI === MCP", async () => {
    const error = new PackageIntelligenceBackendError(
      "upstream timed out",
      504,
      "TIMEOUT",
    );
    const fn = mock(() => Promise.reject(error));
    const cli = await cliJson(
      "npm:express",
      {},
      cliDeps({
        packageIntelligenceService: createMockPackageIntelligenceService({
          packageVulnerabilities: fn as never,
        }),
      }),
    );
    const { json, isError } = await mcpJson(
      { target: "npm:express" },
      fn as never,
    );
    expect(isError).toBe(true);
    expect(cli).toEqual(json);
    expect(cli).toMatchObject({
      code: "TIMEOUT",
      retryable: true,
      error: "upstream timed out",
    });
  });

  it.each(["zig:foo", "zig:foo@v1.0.0"] as const)(
    "PARITY-ERROR-ENVELOPE: rejects %s before calling the package service",
    async (spec) => {
      const packageVulnerabilities = mock(
        async () => defaultVulnerabilityReport,
      );
      const service = createMockPackageIntelligenceService({
        packageVulnerabilities,
      });
      const cli = await cliJson(
        spec,
        {},
        cliDeps({ packageIntelligenceService: service }),
      );
      const { json, isError } = await mcpJson(
        { target: spec },
        packageVulnerabilities,
      );
      expect(isError).toBe(true);
      expect(cli).toEqual(unsupportedZig);
      expect(json).toEqual(unsupportedZig);
      expect(packageVulnerabilities).not.toHaveBeenCalled();
    },
  );

  it("PARITY-ERROR-ENVELOPE: INVALID_ARGUMENT (tag-style version) — shape match via toMatchObject", async () => {
    const cli = await cliJson("npm:express@v4.18.0");
    const { json, isError } = await mcpJson({
      target: "npm:express@v4.18.0",
    });

    expect(isError).toBe(true);
    expect(cli).toMatchObject({
      code: "INVALID_ARGUMENT",
      retryable: false,
      error: expect.any(String),
    });
    expect(json).toMatchObject({
      code: "INVALID_ARGUMENT",
      retryable: false,
      error: expect.any(String),
    });
    expect(Object.keys(cli as object).sort()).toEqual(
      Object.keys(json as object).sort(),
    );
  });

  it("PARITY-PERMISSIVE-SCHEMA: uppercase min_severity input is tolerated on both surfaces (envelope parity)", async () => {
    // Permissive schema + in-handler validation means uppercase
    // severity input flows through buildPackageVulnerabilitiesParams
    // on both surfaces. CLI: parses via resolveMinSeverity. MCP:
    // schema is z.string(), validation delegated to the builder.
    // Both should succeed and emit the same success envelope; no
    // raw Zod error surfaces on either side.
    const fn = mock(() => Promise.resolve(defaultVulnerabilityReport));
    const cli = await cliJson(
      "npm:express",
      { severity: "CRITICAL" },
      cliDeps({
        packageIntelligenceService: createMockPackageIntelligenceService({
          packageVulnerabilities: fn as never,
        }),
      }),
    );
    const { json, isError } = await mcpJson(
      { target: "npm:express", min_severity: "CRITICAL" },
      fn as never,
    );
    expect(isError).toBeUndefined();
    expect(cli).toEqual(json);
  });

  it("PARITY-PERMISSIVE-SCHEMA: invalid min_severity label produces INVALID_ARGUMENT envelope on both surfaces", async () => {
    // "severe" is not a known label. Both surfaces should reject
    // via the in-handler builder with a structured envelope; neither
    // should surface a raw Zod error.
    const cli = await cliJson("npm:express", { severity: "severe" });
    const { json, isError } = await mcpJson({
      target: "npm:express",
      min_severity: "severe",
    });
    expect(isError).toBe(true);
    expect(cli).toMatchObject({
      code: "INVALID_ARGUMENT",
      retryable: false,
    });
    expect(json).toMatchObject({
      code: "INVALID_ARGUMENT",
      retryable: false,
    });
  });
});

describe("direct unknown JSON parity", () => {
  it("keeps unknown counts, status and raw reasons lossless on both surfaces", async () => {
    const report = structuredClone(defaultVulnerabilityReport);
    Object.assign(report.security!, {
      unknownVulnerabilityCount: 3,
      assessmentStatus: "FUTURE_STATUS",
    });
    Object.assign(report.security!.vulnerabilities![0]!, {
      assessmentStatus: "UNKNOWN",
      assessmentReasons: ["INVALID_RANGE", "FUTURE_REASON"],
      affectsInspectedVersion: false,
    });
    const service = createMockPackageIntelligenceService({
      packageVulnerabilities: mock(async () => report),
    });
    const cli = await cliJson(
      "npm:express",
      { scope: "unknown" },
      cliDeps({ packageIntelligenceService: service }),
    );
    const mcp = await mcpJson(
      { target: "npm:express", advisory_scope: "unknown" },
      async () => report,
    );
    expect(cli).toEqual(mcp.json);
    expect(cli).toMatchObject({
      filter: { advisoryScope: "unknown" },
      summary: {
        unknownVulnerabilityCount: 3,
        assessmentStatus: "FUTURE_STATUS",
      },
      advisories: expect.arrayContaining([
        expect.objectContaining({
          assessmentStatus: "UNKNOWN",
          assessmentReasons: ["INVALID_RANGE", "FUTURE_REASON"],
        }),
      ]),
    });
  });
  it("accepts transitive unknown scope identically on both surfaces", async () => {
    const report = structuredClone(defaultVulnerabilityReport);
    report.transitive = {
      advisoryScope: "UNKNOWN",
      totalPackagesAnalyzed: 2,
      packageCount: 1,
      occurrenceCount: 1,
      affectedCount: 0,
      nonAffectingCount: 0,
      unknownCount: 1,
      totalCount: 1,
      packages: [
        {
          registry: "PYPI",
          name: "unknown-only",
          occurrenceCount: 1,
          affectedCount: 0,
          nonAffectingCount: 0,
          unknownCount: 1,
          totalCount: 1,
          occurrences: [
            {
              version: "1.0",
              affectsResolvedVersion: false,
              assessmentStatus: "UNKNOWN",
              assessmentReasons: ["INVALID_RANGE", "FUTURE_REASON"],
              matchedAffectedVersionRanges: [],
              fixVersionsAboveResolved: [],
              advisory: { osvId: "UNKNOWN-1" },
            },
          ],
        },
      ],
    };
    const call = mock(async () => report);
    const cli = await cliJson(
      "npm:express",
      { scope: "unknown", transitive: true },
      cliDeps({
        packageIntelligenceService: createMockPackageIntelligenceService({
          packageVulnerabilities: call,
        }),
      }),
    );
    const mcp = await mcpJson(
      {
        target: "npm:express",
        advisory_scope: "unknown",
        include_transitive: true,
      },
      call,
    );
    expect(cli).toEqual(mcp.json);
    expect(cli).toMatchObject({
      transitive: {
        advisoryScope: "unknown",
        summary: { unknownCount: 1, totalCount: 1 },
        packages: [
          {
            occurrences: [
              {
                assessmentStatus: "UNKNOWN",
                assessmentReasons: ["INVALID_RANGE", "FUTURE_REASON"],
              },
            ],
          },
        ],
      },
    });
    expect(call).toHaveBeenCalledTimes(2);
    for (const [params] of call.mock.calls as unknown as Array<
      [Record<string, unknown>]
    >)
      expect(params).toMatchObject({
        advisoryScope: "UNKNOWN",
        includeTransitive: true,
      });
  });
});

describe("source detail parity", () => {
  it("preserves complete source entries and maps the opt-in identically", async () => {
    const report = structuredClone(defaultVulnerabilityReport);
    report.sourceDetails = [
      {
        advisoryId: report.security!.vulnerabilities![0]!.osvId ?? null,
        source: null,
        error: {
          code: "TIMEOUT",
          message: "Current source record unavailable (TIMEOUT).",
          retryable: true,
        },
      },
    ];
    const packageVulnerabilities = mock(
      async (
        _params: Parameters<
          PackageIntelligenceService["packageVulnerabilities"]
        >[0],
      ) => report,
    );
    const previousExitCode = process.exitCode ?? 0;
    try {
      const cli = await cliJson(
        "npm:express",
        { details: true },
        cliDeps({
          packageIntelligenceService: createMockPackageIntelligenceService({
            packageVulnerabilities,
          }),
        }),
      );
      expect(process.exitCode).toBe(1);
      const mcp = await mcpJson(
        { target: "npm:express", details: true },
        packageVulnerabilities as never,
      );
      expect(cli).toEqual(mcp.json);
      expect(mcp.isError).toBeUndefined();
      for (const [params] of packageVulnerabilities.mock.calls)
        expect(params.includeSourceDetails).toBe(true);
    } finally {
      process.exitCode = previousExitCode;
    }
  });
});

it.each([false, true])(
  "offers native dependency source follow-ups with direct rows=%s",
  async (directRows) => {
    const report = transitiveVulnerabilityReport();
    report.sourceDetails = [];
    if (!directRows) {
      report.security!.vulnerabilities = [];
      report.security!.affectedVulnerabilityCount = 0;
      report.security!.nonAffectingVulnerabilityCount = 0;
      report.security!.allVulnerabilityCount = 0;
      report.security!.currentVersionAffected = false;
    } else
      report.sourceDetails = [
        {
          advisoryId: report.security!.vulnerabilities![0]!.osvId ?? null,
          source: null,
        },
      ];
    const service = createMockPackageIntelligenceService({
      packageVulnerabilities: mock(async () => report),
    });
    const writes: string[] = [];
    const writeSpy = spyOn(process.stdout, "write").mockImplementation(
      (chunk) => {
        writes.push(String(chunk));
        return true;
      },
    );
    try {
      await pkgVulnsAction(
        "npm:express",
        { transitive: true, details: true },
        cliDeps({ packageIntelligenceService: service }),
      );
    } finally {
      writeSpy.mockRestore();
    }
    const cli = stripVTControlCharacters(writes.join("")).replace(/\s+/g, " ");
    const tool = createParityMcpTool("pkg_vulns", {
      packageIntelligenceService: service,
    });
    const result = await tool.handler(
      { target: "npm:express", include_transitive: true, details: true },
      {},
    );
    const mcp = (result.content[0]?.text ?? "").replace(/\s+/g, " ");
    expect(
      cli.includes("Source results cover selected direct advisories."),
    ).toBe(directRows);
    expect(cli).toContain(
      "githits vulns --verbose --json -- 'GHSA-body-parser'",
    );
    expect(
      mcp.includes("Source results cover selected direct advisories."),
    ).toBe(directRows);
    expect(mcp).toContain("registry:name@resolvedVersion with details=true");
    expect(mcp).not.toContain("githits vulns");
    if (directRows) {
      expect(cli).toContain("Current source record unavailable.");
      expect(mcp).toContain("Current source record unavailable.");
    }
  },
);

it.each([undefined, false, true])(
  "maps details=%s identically without inferring it from JSON or verbose",
  async (details) => {
    const call = mock(async () => structuredClone(defaultVulnerabilityReport));
    const deps = cliDeps({
      packageIntelligenceService: createMockPackageIntelligenceService({
        packageVulnerabilities: call,
      }),
    });
    await cliJson("npm:express", { details, verbose: true }, deps);
    await mcpJson({ target: "npm:express", details }, call);
    expect(call).toHaveBeenCalledTimes(2);
    for (const [params] of call.mock.calls as unknown as Array<
      [Record<string, unknown>]
    >)
      expect(params.includeSourceDetails).toBe(
        details === true ? true : undefined,
      );
  },
);

it.each([undefined, true])(
  "offers dependency-only reports with details=%s without claiming empty reports are embedded",
  async (details) => {
    const report = transitiveVulnerabilityReport();
    report.security!.vulnerabilities = [];
    report.security!.affectedVulnerabilityCount = 0;
    report.security!.allVulnerabilityCount = 0;
    if (details) report.sourceDetails = [];
    const service = createMockPackageIntelligenceService({
      packageVulnerabilities: mock(async () => report),
    });
    const writes: string[] = [];
    const writeSpy = spyOn(process.stdout, "write").mockImplementation(
      (chunk) => {
        writes.push(String(chunk));
        return true;
      },
    );
    try {
      await pkgVulnsAction(
        "npm:express",
        { details, transitive: true },
        cliDeps({ packageIntelligenceService: service }),
      );
    } finally {
      writeSpy.mockRestore();
    }
    const cli = stripVTControlCharacters(writes.join("")).replace(/\s+/g, " ");
    expect(cli).toContain(
      "Full dependency advisory report: githits vulns --verbose --json -- 'GHSA-body-parser'",
    );
    expect(cli).not.toContain("Source results cover");
    expect(cli).not.toContain("--details");
    const tool = createParityMcpTool("pkg_vulns", {
      packageIntelligenceService: createMockPackageIntelligenceService({
        packageVulnerabilities: mock(async () => report),
      }),
    });
    const response = await tool.handler(
      { target: "npm:express", include_transitive: true, details },
      {},
    );
    const text = (response.content[0]?.text ?? "").replace(/\s+/g, " ");
    expect(text).toContain("For dependency advisory reports, call pkg_vulns");
    expect(text).toContain("with details=true");
    expect(text).not.toContain("Source results cover");
    expect(text).not.toContain("githits vulns");
  },
);

describe("unified findings parity and exit status", () => {
  const go = {
    registry: "NPM",
    name: "@bufbuild/buf-linux-x64",
    version: "1.49.0",
    component: "Go standard library",
    componentVersion: "1.22.10",
    platform: "linux-x64",
    path: "/buf-linux-x64-1.49.0.tgz",
    artifactDigest: "sha512:fixture-affected",
    summary: "Proxy handling in net/http",
    matchBasis: "LINKED_CODE",
    uncertaintyFlags: [],
    upstreamCommit: null,
    proof: "linked into the binary",
  };
  const openssl = {
    registry: "PYPI",
    name: "cryptography",
    version: "50.0.0",
    component: "OpenSSL",
    componentVersion: "4.0.1",
    platform: "manylinux_2_28_x86_64",
    path: "cryptography-50.0.0-cp311-abi3-manylinux_2_28_x86_64.whl",
    artifactDigest: "sha256:fixture-affected",
    summary: "OpenSSL source release advisory",
    matchBasis: "DECLARED_SOURCE_RELEASE",
    uncertaintyFlags: ["DOWNSTREAM_PATCH_STATE"],
    upstreamCommit: "0123456789abcdef0123456789abcdef01234567",
    proof:
      "package declares this source release, upstream commit 0123456789ab, vendor patches not checked",
  };
  const sqlite = {
    ...openssl,
    name: "sqlite-wheel-fixture",
    version: "1.0.0",
    component: "SQLite",
    componentVersion: "3.51.0",
    path: "sqlite_wheel_fixture-1.0.0-cp311-abi3-manylinux_x86_64.whl",
    summary: "SQLite optional extension advisory",
    matchBasis: "VERIFIED_NATIVE_IDENTITY",
    uncertaintyFlags: ["OPTIONAL_FEATURE_APPLICABILITY"],
    upstreamCommit: "fedcba9876543210fedcba9876543210fedcba98",
    proof:
      "identified from the binary, upstream commit fedcba987654, requires an optional feature that may be disabled",
  };
  it.each([
    { ...go, hasReplacement: true },
    { ...go, hasReplacement: false },
    { ...openssl, hasReplacement: false },
    { ...sqlite, hasReplacement: false },
    {
      ...sqlite,
      matchBasis: "NEW_BACKEND_PROOF",
      uncertaintyFlags: ["NEW_EVIDENCE_LIMIT"],
      proof:
        "new backend proof, upstream commit fedcba987654, new evidence limit unverified",
      hasReplacement: false,
    },
  ])(
    "shows $component bundled findings in CLI and MCP with replacement=$hasReplacement",
    async (fixture) => {
      const {
        hasReplacement,
        componentVersion,
        upstreamCommit,
        matchBasis,
        uncertaintyFlags,
      } = fixture;
      const target = `${fixture.registry.toLowerCase()}:${fixture.name}@${fixture.version}`;
      const packageIdentity = {
        registry: fixture.registry,
        name: fixture.name,
        version: fixture.version,
      };
      const retryAt = "2026-12-10T18:30:00+02:00";
      const advisoryRetryAt = "2026-12-10T19:45:00+02:00";
      const nextStep = "Check the publisher's affected releases.";
      const importingGap = {
        check: "cve_list_package_claims",
        reason: "projection_incomplete",
        message:
          "GitHits is still importing CVE List package claims. Current findings are shown.",
        nextStep: "Retry when the import finishes.",
        retryAt,
      };
      const newGapMessage =
        "The release archive check could not establish component ownership.";
      const newGapStep = "Verify the component's publisher.";
      const divergedReason =
        "The advisory supplies a release range, but it does not settle all recorded Git boundaries.";
      const newGaps = ["CVE-fixture-future", "CVE-fixture-other"].map((id) => ({
        check: "shipped_components",
        reason: "unknown_registry_observation",
        advisoryId: id,
        message: `${id} — ${newGapMessage}`,
        nextStep: newGapStep,
      }));
      const coverageGaps: VulnerabilityCoverageGap[] =
        fixture.name === "cryptography"
          ? [
              ...["CVE-2025-9230", "CVE-2026-2673", "CVE-fixture"].map(
                (id) => ({
                  check: "shipped_components",
                  reason: "diverged_git_fix_boundary",
                  advisoryId: id,
                  divergedFixBoundary: {
                    subject: openssl.upstreamCommit,
                    fixes: ["fixture-fix"],
                  },
                  message: divergedReason,
                  nextStep,
                  ...(id === "CVE-fixture" ? { retryAt: advisoryRetryAt } : {}),
                }),
              ),
              {
                check: "package_version_ranges",
                reason: "invalid_range",
                message: "The package version range could not be evaluated.",
                nextStep,
              },
              {
                check: "package_version_ranges",
                reason: "invalid_range",
                advisoryId: "CVE-2026-144970",
                message:
                  "An advisory range for this release could not be evaluated.",
                nextStep,
              },
              {
                check: "shipped_components",
                reason: "related_component_unproved",
                advisoryId: "CVE-2026-144970",
                message: "The affected component's inclusion is unverified.",
                nextStep,
              },
              importingGap,
              ...newGaps,
            ]
          : [];
      const replacement = hasReplacement
        ? {
            version: "1.53.0",
            path: "/buf-linux-x64-1.53.0.tgz",
            sha512: "fixture-fixed",
          }
        : null;
      const members =
        fixture.component === go.component
          ? [
              {
                path: "package/bin/buf",
                version: componentVersion,
                symbols: ["net/http.ProxyFromEnvironment"],
                upstreamCommit,
              },
              {
                path: "package/bin/protoc-gen-buf-breaking",
                version: componentVersion,
                symbols: [
                  "net/http.ProxyFromEnvironment",
                  "net/http.envProxyFunc",
                ],
                upstreamCommit,
              },
            ]
          : [
              {
                path: "package/.libs/component.so",
                version: componentVersion,
                symbols: [],
                upstreamCommit,
              },
            ];
      const artifact = {
        platform: fixture.platform,
        component: fixture.component,
        path: fixture.path,
        sha512: "fixture-affected",
        artifactDigest: fixture.artifactDigest,
        matchBasis,
        uncertaintyFlags,
        members: upstreamCommit
          ? [
              ...members,
              {
                ...members[0],
                path: "package/.libs/other.so",
                upstreamCommit: "other-commit",
              },
            ]
          : members,
        replacement,
      };
      const evidence = {
        kind: "BUNDLED_COMPONENT",
        bundledArtifact: artifact,
        relationship: "PACKAGE",
        sourceId: "OSV-fixture",
        assessmentStatus: "AFFECTED",
        complete: true,
        reasons: [],
        affectedEntryIndices: null,
        repositoryUrl: null,
        commitSha: null,
        proofKind: null,
        sourceModifiedNs: "1790000000123456789",
        contentDigest: null,
        assessedContentDigest: null,
        evaluatedAt: null,
        checkedAt: null,
        sourceStale: null,
        withdrawnAt: null,
      };
      const group = {
        memberPaths: members.map((member) => member.path),
        component: artifact.component,
        componentVersion,
        platform: artifact.platform,
        artifactPath: artifact.path,
        matchBasis,
        uncertaintyFlags,
        upstreamCommit,
        advisoryCount: 1,
      };
      const componentSeverity = {
        severityScore: 8.5,
        severityType: "CVSS_V3",
        severityBand: "HIGH",
      };
      const severitySummary = {
        highestScore: 8.5,
        high: 1,
        critical: 0,
        medium: 0,
        low: 0,
        unscored: 0,
      };
      const groupDetails = { artifactDigest: artifact.artifactDigest };
      const pageInfo = { hasNextPage: false, endCursor: null, totalCount: 1 };
      const emptyPage = {
        entries: [],
        pageInfo: { ...pageInfo, totalCount: 0 },
      };
      const guidance = {
        candidates: [],
        status:
          fixture.component === "SQLite"
            ? "NO_FIXED_UPSTREAM_RELEASE"
            : "FUTURE_STATUS",
        upstreamReleases:
          fixture.component === "Go standard library"
            ? []
            : [
                {
                  component: fixture.component,
                  advisoryIds: [evidence.sourceId],
                  newestRelease:
                    fixture.component === "SQLite" ? "3.55.0" : "4.0.3",
                  fixedRelease: fixture.component === "SQLite" ? null : "4.0.2",
                  checkedAt: "2026-12-15T21:22:58Z",
                },
              ],
        coverageGaps: [
          {
            check: "bundled_upgrade_guidance",
            reason: "upstream_release_tags_unavailable",
            message: "GitHits could not check release tags.",
            nextStep: "Request this report again.",
            advisoryId: evidence.sourceId,
            advisoryCount: null,
            sampleAdvisoryIds: null,
            retryAt: null,
            divergedFixBoundary: null,
          },
        ],
      };
      const respond = async (_input: unknown, init?: RequestInit) => {
        const { query, variables } = JSON.parse(String(init?.body));
        expect(variables).toMatchObject(packageIdentity);
        const drilldown = query.includes("bundledAdvisories: advisories");
        const compactGaps = query.includes(
          "compactGaps: coverageGaps { check reason advisoryId undecidedAdvisoryIds nextStep retryAt progress component componentVersion platform distributionOrigins { evidenceKind distribution packageName release stream architecture memberPaths packageType sourcePackage purl declarationPath originalPath } }",
        );
        const compactGuidance = query.includes(
          "coverageGaps { check reason message(additionalToComponentReasons: true) nextStep retryAt progress advisoryId advisoryCount undecidedAdvisoryIds component componentVersion platform }",
        );
        const compactGroups = compactGaps || compactGuidance;
        const detailedSeverity = query.includes(
          "componentAdvisories { advisoryId severityScore severityType severityBand }",
        );
        expect(query.includes("includeBundledOnly: false")).toBe(!drilldown);
        expect(query.includes("coverageGaps {")).toBe(!drilldown);
        if (drilldown) {
          // Group member paths come with the first page; a member's origins
          // name their own paths.
          expect(query).not.toMatch(/memberPaths(?! packageType)/);
          expect(query).toContain("artifactDigest matchBasis uncertaintyFlags");
          expect(query).toContain(
            "members { path version symbols upstreamCommit distributionOrigins { evidenceKind distribution packageName release stream architecture memberPaths packageType sourcePackage purl declarationPath originalPath } }",
          );
          expect(query).toContain("replacement { version path sha512 }");
        } else {
          expect(
            query.includes(
              "artifactPath matchBasis uncertaintyFlags upstreamCommit",
            ),
          ).toBe(!compactGuidance);
          expect(query.split("related: advisories")[1]).not.toContain(
            "bundledArtifact",
          );
          expect(query.includes(" memberPaths advisoryCount")).toBe(
            !compactGuidance,
          );
          expect(query.includes("members {")).toBe(!compactGroups);
          expect(query).toContain(
            `upstreamReleases { component advisoryIds newestRelease fixedRelease${compactGuidance ? "" : " checkedAt"} }`,
          );
          expect(query.split("bundledAdvisoryGroups {")[1]).not.toContain(
            "advisoryIds",
          );
          if (compactGaps) {
            expect(query).not.toMatch(
              /evidence\(|registryRepository|sourceModifiedNs/,
            );
          }
          // Compact JSON keeps per-band severity; compact text does not.
          expect(detailedSeverity).toBe(!compactGroups || compactGaps);
          // Compact text names origins from component rows, not groups.
          expect(
            /distributionOrigins|artifactDigest/.test(
              query.split("bundledAdvisoryGroups {")[1]?.split("}")[0] ?? "",
            ),
          ).toBe(!compactGuidance);
        }
        const entries = [
          {
            osvId: evidence.sourceId,
            summary: fixture.summary,
            relationship: "PACKAGE",
            assessmentComplete: true,
            affectsInspectedVersion: true,
            assessmentStatus: "AFFECTED",
            duplicateIds: [],
            affectedVersionRanges: [],
            affectedVersionRangesCount: 0,
            affectedVersionRangesTruncated: false,
            matchedAffectedVersionRanges: [],
            fixedInVersions: [],
            evidence: {
              entries: [
                evidence,
                {
                  ...evidence,
                  kind: "REPOSITORY_COMMIT",
                  bundledArtifact: undefined,
                  repositoryUrl: "https://example.test/source",
                },
              ],
              pageInfo: { ...pageInfo, totalCount: 2 },
            },
          },
        ];
        return Response.json({
          data: {
            packageVulnerabilities: {
              package: packageIdentity,
              security: {
                assessmentStatus: "AFFECTED",
                assessmentReasons: [],
                // Bundled scope gaps can accompany a complete package assessment.
                assessmentComplete: true,
                unknownVulnerabilityCount: 0,
                affectedVulnerabilityCount: 1,
                nonAffectingVulnerabilityCount: 0,
                allVulnerabilityCount: 1,
                currentVersionAffected: true,
                upgradePaths: [],
                ...(drilldown
                  ? {
                      bundledAdvisories: { entries, pageInfo },
                    }
                  : {
                      ...(compactGaps
                        ? {
                            compactGaps: coverageGaps,
                          }
                        : {
                            coverageGaps: coverageGaps.map((gap) => ({
                              ...gap,
                              ...(compactGuidance
                                ? { divergedFixBoundary: undefined }
                                : {}),
                              retryAt: gap.retryAt ?? null,
                            })),
                          }),
                      bundledUpgradeGuidance: guidance,
                      bundledAdvisoryGroups: [
                        {
                          ...group,
                          ...(compactGuidance
                            ? {
                                memberPaths: undefined,
                                matchBasis: undefined,
                                artifactPath: undefined,
                              }
                            : {}),
                          componentAdvisories: [
                            {
                              advisoryId: evidence.sourceId,
                              ...(detailedSeverity
                                ? componentSeverity
                                : {
                                    severityScore:
                                      componentSeverity.severityScore,
                                    severityBand:
                                      componentSeverity.severityBand,
                                  }),
                            },
                          ],
                          componentSeveritySummary: compactGuidance
                            ? undefined
                            : severitySummary,
                          ...(query.includes("artifactDigest")
                            ? groupDetails
                            : {}),
                        },
                      ],
                      advisories: emptyPage,
                      related: emptyPage,
                    }),
              },
            },
          },
        });
      };
      // The service reports a throwing fetch as a network error, so keep the
      // first assertion failure and rethrow it when the command exits.
      let fetchFailure: unknown;
      const fetchFn = mock((input: unknown, init?: RequestInit) =>
        respond(input, init).catch((error: unknown) => {
          fetchFailure ??= error;
          throw error;
        }),
      );
      const service = new PackageIntelligenceServiceImpl(
        "https://example.test/graphql",
        createMockTokenProvider(),
        fetchFn as unknown as typeof fetch,
      );
      const deps = cliDeps({ packageIntelligenceService: service });
      const tool = createParityMcpTool("pkg_vulns", {
        packageIntelligenceService: service,
      });
      for (const verbose of [false, true]) {
        const writes: string[] = [];
        const spy = spyOn(process.stdout, "write").mockImplementation(
          (chunk) => {
            writes.push(String(chunk));
            return true;
          },
        );
        const exitSpy = spyOn(process, "exit").mockImplementation(() => {
          throw fetchFailure ?? new Error("process.exit");
        });
        try {
          await pkgVulnsAction(target, { verbose }, deps);
        } finally {
          spy.mockRestore();
          exitSpy.mockRestore();
        }
        const mcp = await tool.handler({ target, verbose }, {});
        expect(mcp.isError).toBeUndefined();
        for (const [surface, output] of [
          ["cli", writes.join("")],
          ["mcp", mcp.content[0]?.text ?? ""],
        ] as const) {
          const plain = stripVTControlCharacters(output);
          const text = plain.replace(/\s+/g, " ");
          expect(text).toContain(
            "1 advisory affects bundled components (1 high); none are known to affect the package itself. No upgrade ",
          );
          expect(text).toContain(
            verbose
              ? "Affected bundled components"
              : "Affected bundled components",
          );
          expect(text).not.toContain("1 vulnerability affects this version");
          expect(text).toContain(evidence.sourceId);
          if (verbose) {
            expect(text).toContain(
              `${guidance.upstreamReleases.length ? "Incomplete check" : "Not determined"}: ${evidence.sourceId}. GitHits could not check release tags. Request this report again.`,
            );
            if (fixture.component === "SQLite")
              expect(text).toContain(
                `Upstream SQLite releases (checked 2026-12-15) No fix yet: ${evidence.sourceId} (newest release 3.55.0)`,
              );
            else if (fixture.component === "OpenSSL")
              expect(text).toContain(
                `Upstream OpenSSL releases (checked 2026-12-15) Fixed in 4.0.2: ${evidence.sourceId}`,
              );
            else expect(text).not.toContain("Fixed in");
          } else {
            expect(text).not.toContain("GitHits could not check release tags.");
            expect(text).not.toContain("Request this report again.");
            expect(text).toContain(`IDs: ${evidence.sourceId}`);
            expect(text.includes("(incomplete check)")).toBe(
              guidance.upstreamReleases.length > 0,
            );
          }
          expect(text.includes("high 8.5")).toBe(verbose);
          expect(text).not.toContain("unrated");
          expect(text).toContain(`${fixture.component} ${componentVersion}`);
          expect(text.includes(`Artifact: ${fixture.path}`)).toBe(verbose);
          expect(text).toContain(
            verbose
              ? "1 advisory: 1 high (highest 8.5)"
              : "1 advisory, 1 high (highest 8.5)",
          );
          for (const [index, phrase] of fixture.proof.split(", ").entries())
            expect(text.toLowerCase().includes(phrase)).toBe(
              verbose || (index > 0 && !phrase.startsWith("upstream commit")),
            );
          expect(
            text.includes(
              "Verified fix for this advisory on Linux x64: 1.53.0.",
            ),
          ).toBe(hasReplacement && verbose);
          for (const member of members) {
            expect(text.includes(`File: ${member.path}`)).toBe(verbose);
          }
          expect(text).not.toContain("package/.libs/other.so");
          expect(/\d+ undecided advisor/.test(text)).toBe(
            coverageGaps.length > 0,
          );
          // Both modes state each gap's reason, with the ID beside it.
          for (const gap of coverageGaps)
            expect(text).toContain(
              gap.message.replace(`${gap.advisoryId} — `, ""),
            );
          if (coverageGaps.length) {
            if (verbose) {
              // Twice for listed advisories, once for the release-wide check.
              expect(text.split(nextStep)).toHaveLength(4);
              expect(text).toContain(
                `${nextStep.slice(0, -1)} (retry after ${advisoryRetryAt}).`,
              );
            } else {
              // One advisory has two checks and counts once.
              expect(text).toContain("6 undecided advisories");
              expect(plain).toContain(
                "\n\nIncomplete checks for this release\n  GitHits is still importing ",
              );
              expect(text).toContain(
                `${importingGap.message} Retry when the import finishes (retry after 2026-12-10 16:30 UTC).`,
              );
              // Several advisories are one list; one is a lookup, or an MCP label.
              const group = (ids: string, guidance: string) =>
                ids.includes(", ")
                  ? `${guidance} IDs: ${ids}`
                  : surface === "cli"
                    ? `${guidance} Details: githits vulns ${ids}`
                    : `${ids}: ${guidance}`;
              expect(text).toContain(
                group(
                  "CVE-fixture-future, CVE-fixture-other",
                  `${newGapMessage} ${newGapStep}`,
                ),
              );
              expect(text).not.toContain("Check incomplete");
              expect(text).not.toContain("projection incomplete");
              // Identical backend messages group; each states its reason.
              const diverged = divergedReason;
              expect(text).toContain(
                group(
                  "CVE-2025-9230, CVE-2026-2673",
                  `${diverged} ${nextStep}`,
                ),
              );
              expect(text).toContain(
                group(
                  "CVE-fixture",
                  `${diverged} ${nextStep.replace(/\.$/, "")} (retry after 2026-12-10 17:45 UTC).`,
                ),
              );
              expect(text).toContain(
                `The package version range could not be evaluated. ${nextStep}`,
              );
              // One advisory's reasons share their next step once.
              const combined = `An advisory range for this release could not be evaluated. The affected component's inclusion is unverified. ${nextStep}`;
              expect(text).toContain(group("CVE-2026-144970", combined));
              expect(text.match(/CVE-2026-144970/g)).toHaveLength(1);
              expect(text.indexOf(combined)).toBeLessThan(
                text.indexOf(importingGap.message),
              );
              expect(text.indexOf(newGapMessage)).toBeLessThan(
                text.indexOf(importingGap.message),
              );
              expect(text).not.toContain("1 (CVE-");
              expect(text).not.toContain("Fix status uncertain");
            }
          }
          expect(text.split(/Upstream[: ]/)[0]).not.toMatch(/fixed in/i);
          expect(text).not.toMatch(
            /Upgrade to|fixture-affected|net\/http\.(?:ProxyFromEnvironment|envProxyFunc)|warning/i,
          );
        }
      }

      fetchFn.mockClear();
      const compact = await cliJson(target, {}, deps);
      const compactMcp = await tool.handler({ target, format: "json" }, {});
      expect(compact).toEqual(JSON.parse(compactMcp.content[0]?.text ?? ""));
      expect(compact).not.toHaveProperty("summary.coverageGaps");
      if (coverageGaps.length) {
        expect(compact).toHaveProperty(
          "summary.coverageNextSteps",
          expect.arrayContaining([
            { nextStep: importingGap.nextStep, retryAt: importingGap.retryAt },
          ]),
        );
        expect(compact).toHaveProperty("summary.coverageGapCounts", [
          { check: importingGap.check, reason: importingGap.reason, count: 1 },
          {
            check: "package_version_ranges",
            reason: "invalid_range",
            count: 2,
            advisoryIds: ["CVE-2026-144970"],
          },
          {
            check: "shipped_components",
            reason: "diverged_git_fix_boundary",
            count: 3,
            advisoryIds: ["CVE-2025-9230", "CVE-2026-2673", "CVE-fixture"],
          },
          {
            check: "shipped_components",
            reason: "related_component_unproved",
            count: 1,
            advisoryIds: ["CVE-2026-144970"],
          },
          {
            check: "shipped_components",
            reason: "unknown_registry_observation",
            count: 2,
            advisoryIds: ["CVE-fixture-future", "CVE-fixture-other"],
          },
        ]);
      }
      const { upstreamCommit: compactCommit, ...compactIdentity } = group;
      expect(compact).toHaveProperty("bundledUpgradeGuidance", guidance);
      expect(compact).toHaveProperty("bundledAdvisoryGroups", [
        {
          ...compactIdentity,
          ...(compactCommit === null ? {} : { upstreamCommit: compactCommit }),
          artifactDigest: groupDetails.artifactDigest,
          componentSeverity: {
            highestScore: 8.5,
            scores: [
              {
                band: "high",
                score: 8.5,
                scoreType: "CVSS_V3",
                advisoryIds: [evidence.sourceId],
              },
            ],
          },
        },
      ]);
      expect(fetchFn).toHaveBeenCalledTimes(2);
      const cli = await cliJson(target, { verbose: true }, deps);
      const mcp = await tool.handler(
        { target, format: "json", verbose: true },
        {},
      );
      expect(mcp.isError).toBeUndefined();
      expect(cli).toEqual(JSON.parse(mcp.content[0]?.text ?? ""));
      expect(cli).toMatchObject({
        summary: { total: 1, regularAffectedVulnerabilityCount: 0 },
      });
      if (coverageGaps.length) {
        expect(cli).toHaveProperty("summary.coverageGaps", coverageGaps);
      } else {
        expect(cli).not.toHaveProperty("summary.coverageGaps");
      }
      expect(cli).toHaveProperty("bundledUpgradeGuidance", guidance);
      expect(cli).toHaveProperty("bundledAdvisoryGroups", [
        {
          ...group,
          componentSeveritySummary: severitySummary,
          artifactDigest: groupDetails.artifactDigest,
          advisories: [
            {
              id: evidence.sourceId,
              ...componentSeverity,
              summary: fixture.summary,
              matches: [
                {
                  members: members.map(({ path, symbols }) => ({
                    path,
                    symbols,
                  })),
                  ...(replacement ? { replacement } : {}),
                },
              ],
            },
          ],
        },
      ]);
      expect(cli).not.toHaveProperty("upgradePaths");
      expect(cli).not.toHaveProperty("advisories");
      expect(cli).not.toHaveProperty("bundledAdvisories");
    },
  );

  it.each(["coverage", "pagination", "related-source-error"])(
    "preserves %s through CLI/MCP without treating assessment incompleteness as failure",
    async (kind) => {
      const report = structuredClone(defaultVulnerabilityReport);
      report.security!.assessmentComplete = false;
      report.security!.assessmentReasons = ["RELATED_APPLICABILITY_UNPROVED"];
      report.related = {
        totalCount: 1,
        vulnerabilities: [
          {
            osvId: "CVE-related",
            relationship: "RELATED",
            assessmentStatus: "NOT_ASSESSED",
            assessmentComplete: false,
            affectsInspectedVersion: false,
            summary: "Unproved component advisory",
            severityScore: 9.8,
          },
        ],
      };
      if (kind === "pagination") report.paginationComplete = false;
      if (kind === "related-source-error")
        report.related.sourceDetails = [
          {
            advisoryId: "CVE-related",
            source: null,
            error: {
              code: "TIMEOUT",
              message: "Current source record unavailable (TIMEOUT).",
              retryable: true,
            },
          },
        ];
      const service = mock(async () => report);
      const previous = process.exitCode ?? 0;
      process.exitCode = 0;
      try {
        const cli = await cliJson(
          "npm:express",
          {},
          cliDeps({
            packageIntelligenceService: createMockPackageIntelligenceService({
              packageVulnerabilities: service,
            }),
          }),
        );
        expect(process.exitCode).toBe(kind === "coverage" ? 0 : 1);
        const mcp = await mcpJson({ target: "npm:express" }, service);
        expect(cli).toEqual(mcp.json);
        expect(mcp.isError).toBeUndefined();
        expect(cli).toMatchObject({
          summary: {
            total: report.security!.affectedVulnerabilityCount,
            assessmentComplete: false,
          },
          related: {
            advisories: [
              { assessmentStatus: "NOT_ASSESSED", relationship: "RELATED" },
            ],
          },
        });
      } finally {
        process.exitCode = previous;
      }
    },
  );
});

it("keeps excluded evidence separate from findings on both surfaces", async () => {
  const report = zeroVulnsReport();
  const id = "GHSA-example";
  const url = "https://example.org/advisory";
  const sample = [
    {
      id,
      advisoryPublications: [
        {
          advisoryId: id,
          originalId: id,
          sourcePublisher: "GITHUB_PROJECT",
          url,
        },
        {
          advisoryId: id,
          originalId: "CVE-other",
          sourcePublisher: "CVE_LIST",
          url: "https://example.org/other",
        },
      ],
    },
  ];
  Object.assign(report.security!, {
    nonAffectingVulnerabilityCount: 1,
    allVulnerabilityCount: 1,
    nonAffectingExamples: sample,
    latestAdvisoryModifiedAt: "2026-12-09T21:36:01Z",
  });
  const fn = mock(async () => report);
  const service = createMockPackageIntelligenceService({
    packageVulnerabilities: fn,
  });
  const target = "npm:clean@1.0.0";
  const cli = await cliJson(
    target,
    {},
    cliDeps({ packageIntelligenceService: service }),
  );
  expect(cli).toEqual((await mcpJson({ target }, fn)).json);
  expect(cli).toMatchObject({
    summary: {
      scope: "direct_package",
      total: 0,
      nonAffectingExamples: [
        { id, advisoryUrl: url, sourcePublisher: "GITHUB_PROJECT" },
      ],
      samplePublishers: ["GITHUB_PROJECT", "CVE_LIST"],
      sourceCoverage: "unknown",
      feedFreshness: "unknown",
    },
  });
  expect(cli).not.toHaveProperty("advisories");
  for (const verbose of [false, true]) {
    const writes: string[] = [];
    const spy = spyOn(process.stdout, "write").mockImplementation((chunk) => {
      writes.push(String(chunk));
      return true;
    });
    try {
      await pkgVulnsAction(
        target,
        { verbose },
        cliDeps({ packageIntelligenceService: service }),
      );
    } finally {
      spy.mockRestore();
    }
    const tool = createParityMcpTool("pkg_vulns", {
      packageIntelligenceService: service,
    });
    const result = await tool.handler({ target, verbose }, {});
    const text = stripVTControlCharacters(writes.join("")).trim();
    expect(text).toBe(result.content[0]?.text ?? "");
    expect(text).toContain("No known advisories affect this version");
    expect(text).toContain(
      "Publishers of non-affecting examples: GitHub, CVE List",
    );
    expect(text).toContain("Latest advisory edit: 2026-12-09");
    expect(text).toContain(url);
    expect(text.includes("https://example.org/other")).toBe(verbose);
  }
  expect(fn).toHaveBeenCalledTimes(6);
});

it("keeps a reviewed fix disagreement affected and successful across CLI and MCP", async () => {
  const report = structuredClone(defaultVulnerabilityReport);
  const assessmentReasons = ["REVIEWED_FIX_DISAGREEMENT", "FUTURE_REASON"];
  const assessment = {
    assessmentStatus: "AFFECTED",
    assessmentComplete: true,
    assessmentReasons,
  };
  Object.assign(report.security!, assessment);
  Object.assign(report.security!.vulnerabilities![0]!, assessment);
  const service = mock(async () => report);
  const previous = process.exitCode ?? 0;
  process.exitCode = 0;
  try {
    const cli = await cliJson(
      "npm:express",
      {},
      cliDeps({
        packageIntelligenceService: createMockPackageIntelligenceService({
          packageVulnerabilities: service,
        }),
      }),
    );
    expect(process.exitCode).toBe(0);
    const mcp = await mcpJson({ target: "npm:express" }, service);
    expect(mcp.isError).toBeUndefined();
    expect(cli).toEqual(mcp.json);
    expect(cli).toMatchObject({
      summary: assessment,
      advisories: expect.arrayContaining([
        expect.objectContaining({
          affectsInspectedVersion: true,
          assessmentReasons,
        }),
      ]),
    });
  } finally {
    process.exitCode = previous;
  }
});

it("replaces component gaps with the same counts on both surfaces, with source details", async () => {
  const queries: string[] = [];
  const emptyPage = {
    entries: [],
    pageInfo: { hasNextPage: false, endCursor: null, totalCount: 0 },
  };
  const fetchFn = mock(async (_input: unknown, init?: RequestInit) => {
    const { query } = JSON.parse(String(init?.body));
    queries.push(query.replace(/\s+/g, " "));
    return Response.json({
      data: {
        packageVulnerabilities: {
          package: {
            registry: "PYPI",
            name: "psycopg2-binary",
            version: "2.9.13",
          },
          security: {
            assessmentStatus: "UNKNOWN",
            assessmentReasons: [],
            assessmentComplete: false,
            unknownVulnerabilityCount: 0,
            affectedVulnerabilityCount: 0,
            nonAffectingVulnerabilityCount: 0,
            allVulnerabilityCount: 0,
            currentVersionAffected: false,
            upgradePaths: [],
            corpusChecks: [],
            coverageGaps: [
              {
                check: "shipped_components",
                reason: "diverged_git_fix_boundary",
                message: "A Git scope for CVE-2018-5729 remains unresolved.",
                nextStep: "Check the publisher's affected releases.",
                retryAt: null,
                progress: "STOPPED",
                advisoryId: "CVE-2018-5729",
                advisoryCount: null,
                component: "MIT Kerberos",
                componentVersion: "1.15.1",
                platform: "manylinux_2_17_x86_64",
              },
            ],
            componentCoverage: [
              {
                component: "MIT Kerberos",
                componentVersion: "1.15.1",
                platform: "manylinux_2_17_x86_64",
                unresolvedAdvisoryCount: 2,
                continuingAdvisoryCount: 0,
                advisoryIds: ["CVE-2030-0001", "CVE-2030-0002"],
              },
            ],
            bundledAdvisoryGroups: [],
            bundledUpgradeGuidance: null,
            advisories: emptyPage,
            related: emptyPage,
          },
        },
      },
    });
  });
  const service = new PackageIntelligenceServiceImpl(
    "https://example.test/graphql",
    createMockTokenProvider(),
    fetchFn as unknown as typeof fetch,
  );
  const target = "pypi:psycopg2-binary@2.9.13";
  const writes: string[] = [];
  const spy = spyOn(process.stdout, "write").mockImplementation((chunk) => {
    writes.push(String(chunk));
    return true;
  });
  const previousExitCode = process.exitCode ?? 0;
  try {
    await pkgVulnsAction(
      target,
      { details: true },
      cliDeps({ packageIntelligenceService: service }),
    );
  } finally {
    spy.mockRestore();
    process.exitCode = previousExitCode;
  }
  const mcp = await createParityMcpTool("pkg_vulns", {
    packageIntelligenceService: service,
  }).handler({ target, details: true }, {});
  expect(queries).toHaveLength(2);
  for (const query of queries) {
    expect(query).toContain(
      "coverageGaps { check reason message(additionalToComponentReasons: true) nextStep retryAt progress advisoryId advisoryCount undecidedAdvisoryIds component componentVersion platform }",
    );
    expect(query).toContain(
      "componentCoverage { component componentVersion platform unresolvedAdvisoryCount continuingAdvisoryCount advisoryIds versionMatchedAdvisoryIds versionMatchedSeveritySummary { highestScore critical high medium low unscored } distributionOrigins { evidenceKind distribution packageName release stream architecture } memberCount uncheckedVendorPatchMemberCount }",
    );
  }
  // Both surfaces share the layout.
  const layout =
    "GitHits could not determine\nwhether 2 bundled advisories apply.\nReasons and IDs: ";
  for (const [surface, output] of [
    ["cli", writes.join("")],
    ["mcp", mcp.content[0]?.text ?? ""],
  ] as const) {
    const text = stripVTControlCharacters(output);
    expect(text, surface).toContain(layout);
    expect(text, surface).not.toMatch(/CVE-2018-5729|CVE-2030/);
  }
});

it("names the backend's undecided gap IDs on both surfaces", async () => {
  const row = (osvId: string, affected: boolean) => ({
    osvId,
    relationship: "PACKAGE",
    assessmentComplete: true,
    summary: `Advisory ${osvId}`,
    aliases: [],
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
    affectsInspectedVersion: affected,
    assessmentStatus: affected ? "AFFECTED" : "NON_AFFECTING",
    assessmentReasons: [],
    matchedAffectedVersionRanges: [],
    sourceDetails: null,
    evidence: {
      entries: [],
      pageInfo: { hasNextPage: false, endCursor: null, totalCount: 0 },
    },
  });
  const emptyPage = {
    entries: [],
    pageInfo: { hasNextPage: false, endCursor: null, totalCount: 0 },
  };
  const fetchFn = mock(async (_input: unknown, init?: RequestInit) => {
    const { variables } = JSON.parse(String(init?.body));
    // The affected finding arrives on the second page.
    const second = variables.after === "p2";
    return Response.json({
      data: {
        packageVulnerabilities: {
          package: { registry: "NPM", name: "example", version: "1.0.0" },
          security: {
            assessmentStatus: "AFFECTED",
            assessmentReasons: [],
            assessmentComplete: false,
            unknownVulnerabilityCount: 0,
            affectedVulnerabilityCount: 1,
            nonAffectingVulnerabilityCount: 1,
            allVulnerabilityCount: 2,
            currentVersionAffected: true,
            upgradePaths: [],
            corpusChecks: [],
            coverageGaps: [
              {
                check: "repository_release",
                reason: "disputed_release",
                message: "2 advisories dispute this release.",
                nextStep: "Check the release notes.",
                retryAt: null,
                progress: "STOPPED",
                advisoryId: null,
                advisoryCount: 2,
                advisoryIds: ["CVE-2030-0500", "CVE-2030-0501"],
                undecidedAdvisoryIds: ["CVE-2030-0501"],
                component: null,
                componentVersion: null,
                platform: null,
                divergedFixBoundary: null,
              },
              {
                check: "repository_release",
                reason: "disputed_release",
                message: "1 advisory disputes this release.",
                nextStep: "Check the advisory.",
                retryAt: null,
                progress: "STOPPED",
                advisoryId: "CVE-2030-0500",
                advisoryCount: null,
                advisoryIds: ["CVE-2030-0500"],
                undecidedAdvisoryIds: [],
                component: null,
                componentVersion: null,
                platform: null,
                divergedFixBoundary: null,
              },
            ],
            componentCoverage: [],
            bundledAdvisoryGroups: [],
            bundledUpgradeGuidance: null,
            advisories: second
              ? {
                  entries: [row("CVE-2030-0500", true)],
                  pageInfo: {
                    hasNextPage: false,
                    endCursor: null,
                    totalCount: 2,
                  },
                }
              : {
                  entries: [row("CVE-2030-0400", false)],
                  pageInfo: {
                    hasNextPage: true,
                    endCursor: "p2",
                    totalCount: 2,
                  },
                },
            related: emptyPage,
          },
        },
      },
    });
  });
  const service = new PackageIntelligenceServiceImpl(
    "https://example.test/graphql",
    createMockTokenProvider(),
    fetchFn as unknown as typeof fetch,
  );
  const target = "npm:example@1.0.0";
  for (const verbose of [false, true]) {
    const writes: string[] = [];
    const spy = spyOn(process.stdout, "write").mockImplementation((chunk) => {
      writes.push(String(chunk));
      return true;
    });
    const previousExitCode = process.exitCode ?? 0;
    try {
      await pkgVulnsAction(
        target,
        { verbose },
        cliDeps({ packageIntelligenceService: service }),
      );
    } finally {
      spy.mockRestore();
      process.exitCode = previousExitCode;
    }
    const mcp = await createParityMcpTool("pkg_vulns", {
      packageIntelligenceService: service,
    }).handler({ target, verbose }, {});
    for (const [surface, output, ids] of [
      ["cli", writes.join(""), "githits vulns CVE-2030-0501"],
      ["mcp", mcp.content[0]?.text ?? "", "\n  IDs: CVE-2030-0501"],
    ] as const) {
      const text = stripVTControlCharacters(output);
      const label = `${surface} verbose=${verbose}`;
      expect(text, label).toContain("2 advisories dispute this release.");
      expect(text, label).toContain(ids);
      // The affected finding stays a finding, never an undecided gap ID.
      expect(text, label).toContain("CVE-2030-0500");
      expect(text, label).not.toMatch(
        /CVE-2030-0500,|CVE-2030-0500 CVE-2030-0501/,
      );
      expect(text, label).not.toContain("1 advisory disputes this release.");
    }
  }
});

it("keeps the backend's undecided gap IDs in compact JSON on both surfaces", async () => {
  const emptyPage = {
    entries: [],
    pageInfo: { hasNextPage: false, endCursor: null, totalCount: 0 },
  };
  const gap = (
    check: string,
    reason: string,
    advisoryId: string | null,
    undecidedAdvisoryIds: string[] | null,
  ) => ({
    check,
    reason,
    advisoryId,
    undecidedAdvisoryIds,
    nextStep: "Check the release notes.",
    retryAt: null,
    progress: "STOPPED",
  });
  const queries: string[] = [];
  const fetchFn = mock(async (_input: unknown, init?: RequestInit) => {
    const { query } = JSON.parse(String(init?.body));
    queries.push(query);
    return Response.json({
      data: {
        packageVulnerabilities: {
          package: { registry: "NPM", name: "example", version: "1.0.0" },
          security: {
            assessmentStatus: "AFFECTED",
            assessmentReasons: [],
            assessmentComplete: false,
            unknownVulnerabilityCount: 0,
            affectedVulnerabilityCount: 0,
            nonAffectingVulnerabilityCount: 0,
            allVulnerabilityCount: 0,
            currentVersionAffected: false,
            upgradePaths: [],
            corpusChecks: [],
            compactGaps: [
              gap("release_source", "release_ref_not_found", null, null),
              gap("shipped_components", "bundled_git_scope_unresolved", null, [
                "CVE-2030-0702",
                "CVE-2030-0701",
              ]),
              gap(
                "shipped_components",
                "bundled_git_scope_unresolved",
                "CVE-2030-0701",
                ["CVE-2030-0701"],
              ),
              // Every advisory of this check is confirmed.
              gap(
                "repository_release",
                "disputed_release",
                "CVE-2030-0700",
                [],
              ),
            ],
            componentCoverage: [],
            bundledAdvisoryGroups: [],
            bundledUpgradeGuidance: null,
            advisories: emptyPage,
            related: emptyPage,
          },
        },
      },
    });
  });
  const service = new PackageIntelligenceServiceImpl(
    "https://example.test/graphql",
    createMockTokenProvider(),
    fetchFn as unknown as typeof fetch,
  );
  const target = "npm:example@1.0.0";
  const cli = await cliJson(
    target,
    {},
    cliDeps({ packageIntelligenceService: service }),
  );
  const mcp = await createParityMcpTool("pkg_vulns", {
    packageIntelligenceService: service,
  }).handler({ target, format: "json" }, {});
  expect(queries).toHaveLength(2);
  for (const query of queries)
    expect(query).toContain(
      "compactGaps: coverageGaps { check reason advisoryId undecidedAdvisoryIds nextStep retryAt progress component componentVersion platform distributionOrigins { evidenceKind distribution packageName release stream architecture memberPaths packageType sourcePackage purl declarationPath originalPath } }",
    );
  const counts = [
    {
      check: "release_source",
      reason: "release_ref_not_found",
      count: 1,
      undecidedAdvisoryIds: null,
    },
    {
      check: "repository_release",
      reason: "disputed_release",
      count: 1,
      advisoryIds: ["CVE-2030-0700"],
      undecidedAdvisoryIds: [],
    },
    {
      check: "shipped_components",
      reason: "bundled_git_scope_unresolved",
      count: 2,
      advisoryIds: ["CVE-2030-0701"],
      undecidedAdvisoryIds: ["CVE-2030-0702", "CVE-2030-0701"],
    },
  ];
  for (const [surface, json] of [
    ["cli", cli],
    ["mcp", JSON.parse(mcp.content[0]?.text ?? "")],
  ] as const) {
    const summary = (json as { summary: Record<string, unknown> }).summary;
    expect(summary.coverageGapCounts, surface).toEqual(counts);
    // Compact JSON is a summary: every ID of a grouped gap stays verbose.
    expect(summary.coverageGaps, surface).toBeUndefined();
  }
});

it.each([
  ["scope", { scope: "unknown" }, { advisory_scope: "unknown" }],
  ["severity", { severity: "high" }, { min_severity: "high" }],
] as const)(
  "names only the backend's undecided IDs behind a %s filter on both surfaces",
  async (_filter, cliFilter, mcpFilter) => {
    const emptyPage = {
      entries: [],
      pageInfo: { hasNextPage: false, endCursor: null, totalCount: 0 },
    };
    const gap = (
      message: string,
      advisoryIds: string[],
      undecidedAdvisoryIds: string[],
      advisoryId: string | null = null,
    ) => ({
      check: "repository_release",
      reason: "disputed_release",
      message,
      nextStep: "Check the release notes.",
      retryAt: null,
      progress: "STOPPED",
      advisoryId,
      advisoryCount: advisoryId ? null : advisoryIds.length,
      advisoryIds,
      undecidedAdvisoryIds,
      component: null,
      componentVersion: null,
      platform: null,
      divergedFixBoundary: null,
    });
    const queries: string[] = [];
    const fetchFn = mock(async (_input: unknown, init?: RequestInit) => {
      const { query } = JSON.parse(String(init?.body));
      queries.push(query);
      return Response.json({
        data: {
          // The filtered listing shows neither confirmed affected advisory.
          packageVulnerabilities: {
            package: { registry: "NPM", name: "example", version: "1.0.0" },
            security: {
              assessmentStatus: "AFFECTED",
              assessmentReasons: [],
              assessmentComplete: false,
              unknownVulnerabilityCount: 1,
              affectedVulnerabilityCount: 2,
              nonAffectingVulnerabilityCount: 0,
              allVulnerabilityCount: 3,
              currentVersionAffected: true,
              upgradePaths: [],
              corpusChecks: [],
              coverageGaps: [
                // The backend leaves out the confirmed advisories whatever
                // the filter.
                gap(
                  "3 advisories dispute this release.",
                  ["CVE-2030-0600", "CVE-2030-0601", "CVE-2030-0602"],
                  ["CVE-2030-0602"],
                ),
                gap(
                  "1 advisory disputes this release.",
                  ["CVE-2030-0600"],
                  [],
                  "CVE-2030-0600",
                ),
              ],
              componentCoverage: [],
              bundledAdvisoryGroups: [],
              bundledUpgradeGuidance: null,
              regularAffected: { pageInfo: { totalCount: 1 } },
              advisories: emptyPage,
              related: emptyPage,
            },
          },
        },
      });
    });
    const service = new PackageIntelligenceServiceImpl(
      "https://example.test/graphql",
      createMockTokenProvider(),
      fetchFn as unknown as typeof fetch,
    );
    const target = "npm:example@1.0.0";
    for (const verbose of [false, true]) {
      const writes: string[] = [];
      const spy = spyOn(process.stdout, "write").mockImplementation((chunk) => {
        writes.push(String(chunk));
        return true;
      });
      const previousExitCode = process.exitCode ?? 0;
      try {
        await pkgVulnsAction(
          target,
          { verbose, ...cliFilter },
          cliDeps({ packageIntelligenceService: service }),
        );
      } finally {
        spy.mockRestore();
        process.exitCode = previousExitCode;
      }
      const mcp = await createParityMcpTool("pkg_vulns", {
        packageIntelligenceService: service,
      }).handler({ target, verbose, ...mcpFilter }, {});
      for (const [surface, output] of [
        ["cli", writes.join("")],
        ["mcp", mcp.content[0]?.text ?? ""],
      ] as const) {
        const text = stripVTControlCharacters(output);
        const label = `${surface} verbose=${verbose}`;
        expect(text, label).toContain("3 advisories dispute this release.");
        expect(text, label).toContain("CVE-2030-0602");
        expect(text, label).not.toMatch(/CVE-2030-060[01]/);
        expect(text, label).not.toContain("1 advisory disputes this release.");
      }
    }
    expect(queries.length).toBeGreaterThan(0);
    for (const query of queries) {
      expect(query).toContain("undecidedAdvisoryIds");
      expect(query.match(/packageVulnerabilities\(/g)).toHaveLength(1);
    }
  },
);

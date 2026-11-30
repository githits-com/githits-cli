import { describe, expect, it, mock } from "bun:test";
import { PackageIntelligenceServiceImpl } from "./package-intelligence-service.js";
import {
  createMockPackageLifecycle,
  createMockTokenProvider,
} from "./test-helpers.js";

interface SelectedSecurity {
  selectedVersionAffected: boolean;
  assessmentStatus: string;
  assessmentComplete: boolean;
  assessmentReasons: string[];
  affectedVulnerabilityCount: number;
  unknownVulnerabilityCount: number;
}
interface Wire {
  data: {
    packageOverview: {
      package: { registry: string; name: string };
      advisoryHistory: {
        total: number;
        recent?: Array<{ osvId: string }>;
      } | null;
      security: SelectedSecurity | null;
      releaseSelection: { resolvedVersion: string } | null;
      selectedVersion: {
        licenseInfo: {
          displayValue: string;
          kind: string;
          status: string;
          scope: string;
        };
        lifecycle: ReturnType<typeof createMockPackageLifecycle> | null;
        registryRepository: { id: string; name: string; url: string } | null;
      } | null;
    } | null;
  };
  errors?: Array<{
    message: string;
    path: string[];
    extensions: Record<string, unknown>;
  }>;
}
function fixture(): Wire {
  return {
    data: {
      packageOverview: {
        package: { registry: "NPM", name: "example" },
        advisoryHistory: { total: 0, recent: [] },
        security: {
          selectedVersionAffected: true,
          assessmentStatus: "AFFECTED",
          assessmentComplete: false,
          assessmentReasons: ["RELATED_APPLICABILITY_UNPROVED"],
          affectedVulnerabilityCount: 1,
          unknownVulnerabilityCount: 0,
        },
        releaseSelection: { resolvedVersion: "1.0.0" },
        selectedVersion: {
          licenseInfo: {
            displayValue: "MIT",
            kind: "PUBLISHER_DECLARATION",
            status: "expression",
            scope: "RELEASE",
          },
          lifecycle: createMockPackageLifecycle(),
          registryRepository: {
            id: "npm",
            name: "npm",
            url: "https://registry.npmjs.org",
          },
        },
      },
    },
  };
}
function setup(body: Wire) {
  const requests: Array<{ query: string; variables: Record<string, unknown> }> =
    [];
  const fetchFn = mock(
    async (_url: unknown, init?: RequestInit): Promise<Response> => {
      requests.push(JSON.parse(String(init?.body)));
      return Response.json(body);
    },
  );
  const token = createMockTokenProvider();
  const service = new PackageIntelligenceServiceImpl(
    "https://example.test",
    token,
    fetchFn as unknown as typeof fetch,
  );
  return {
    requests,
    token,
    run: (includeVerboseFields = false) =>
      service.packageSummary({
        registry: "NPM",
        packageName: "example",
        includeVerboseFields,
      }),
  };
}
describe("overview combined selected security", () => {
  it.each([false, true])(
    "uses one packageOverview root for independent scoped facts (verbose=%s)",
    async (verbose) => {
      const h = setup(fixture());
      const r = await h.run(verbose);
      expect(r.security).toMatchObject({
        vulnerabilityCount: 1,
        allVulnerabilityCount: 0,
        hasCurrentVulnerabilities: true,
        assessmentStatus: "AFFECTED",
        assessmentComplete: false,
        assessmentReasons: ["RELATED_APPLICABILITY_UNPROVED"],
        unknownVulnerabilityCount: 0,
      });
      expect(h.requests).toHaveLength(1);
      expect(h.requests[0]!.variables).toEqual({
        registry: "NPM",
        name: "example",
        includeVerboseFields: verbose,
      });
      const query = h.requests[0]!.query;
      expect(query.match(/packageOverview\(/g)).toHaveLength(1);
      expect(query).not.toContain("packageSummary");
      expect(r.package.registry).toBe("npm");
      for (const field of [
        "selectedVersionAffected",
        "assessmentStatus",
        "assessmentComplete",
        "assessmentReasons",
        "affectedVulnerabilityCount",
        "unknownVulnerabilityCount",
      ])
        expect(query).toContain(field);
      expect(query).not.toMatch(
        /\bvulnerabilityCount\b|hasCurrentVulnerabilities|\bevidence\s*\(|contentDigest|sourceDetails|packageVulnerabilityCount/,
      );
      expect(query).toContain("recent @include(if: $includeVerboseFields)");
      expect(query).toContain(
        "recentChangelogs(limit: 3) @include(if: $includeVerboseFields)",
      );
      expect(r.package.registryRepository?.id).toBe("npm");
    },
  );
  it.each(["no-security", "no-selection"])(
    "preserves native history independently of %s",
    async (mode) => {
      const b = fixture();
      b.data.packageOverview!.advisoryHistory = {
        total: 2,
        recent: [{ osvId: "historical" }],
      };
      if (mode === "no-security") b.data.packageOverview!.security = null;
      else {
        b.data.packageOverview!.releaseSelection = null;
        b.data.packageOverview!.selectedVersion = null;
      }
      const r = await setup(b).run(true);
      expect(r.security?.vulnerabilityCount).toBeUndefined();
      expect(r.security?.hasCurrentVulnerabilities).toBeUndefined();
      expect(r.security?.allVulnerabilityCount).toBe(2);
      expect(r.security?.recentVulnerabilities).toEqual([
        { osvId: "historical" },
      ]);
    },
  );
  it("keeps selected findings independently of absent native history", async () => {
    const b = fixture();
    b.data.packageOverview!.advisoryHistory = null;
    const r = await setup(b).run();
    expect(r.security?.vulnerabilityCount).toBe(1);
    expect(r.security?.allVulnerabilityCount).toBeUndefined();
  });
  it("keeps selected findings when the native history resolver fails", async () => {
    const b = fixture();
    b.data.packageOverview!.advisoryHistory = null;
    b.errors = [
      {
        message: "Native advisory history unavailable",
        path: ["packageOverview", "advisoryHistory"],
        extensions: { code: "UPSTREAM_ERROR" },
      },
    ];
    const r = await setup(b).run();
    expect(r.security?.vulnerabilityCount).toBe(1);
    expect(r.security?.allVulnerabilityCount).toBeUndefined();
  });
  it.each(["total", "recent"])(
    "retains the optional native history throttle with readable sibling facts when %s is unavailable",
    async (facet) => {
      const b = fixture();
      b.data.packageOverview!.advisoryHistory =
        facet === "total" ? null : { total: 2 };
      b.errors = [
        {
          message: "Raw provider details",
          path: [
            "packageOverview",
            "advisoryHistory",
            ...(facet === "recent" ? ["recent"] : []),
          ],
          extensions: {
            code: "RATE_LIMITED",
            retryable: true,
            retry_after_ms: 2500,
          },
        },
      ];
      const r = await setup(b).run(true);
      expect(r.security?.vulnerabilityCount).toBe(1);
      expect(r.security?.allVulnerabilityCount).toBe(
        facet === "recent" ? 2 : undefined,
      );
      expect(r.security?.recentVulnerabilities).toBeUndefined();
      expect(r.advisoryHistoryError).toMatchObject({
        code: "RATE_LIMITED",
        retryable: true,
        retryAfterMs: 2500,
      });
      expect(JSON.stringify(r)).not.toContain("Raw provider details");
    },
  );
  it("preserves Related-only incompleteness without promoting its positive", async () => {
    const b = fixture();
    Object.assign(b.data.packageOverview!.security!, {
      selectedVersionAffected: false,
      affectedVulnerabilityCount: 0,
      assessmentStatus: "NON_AFFECTING",
    });
    const r = await setup(b).run();
    expect(r.security).toMatchObject({
      vulnerabilityCount: 0,
      hasCurrentVulnerabilities: false,
      unknownVulnerabilityCount: 0,
      assessmentComplete: false,
      assessmentReasons: ["RELATED_APPLICABILITY_UNPROVED"],
    });
  });
  it.each(["security", "repository"])(
    "isolates %s optional errors",
    async (facet) => {
      const b = fixture();
      const path =
        facet === "security"
          ? ["packageOverview", "security"]
          : ["packageOverview", "selectedVersion", "registryRepository"];
      b.errors = [
        {
          message: "private provider response",
          path,
          extensions: {
            code: "RATE_LIMITED",
            retryable: true,
            retry_after_ms: 1501,
          },
        },
      ];
      if (facet === "security") b.data.packageOverview!.security = null;
      if (facet === "repository")
        b.data.packageOverview!.selectedVersion!.registryRepository = null;
      const r = await setup(b).run();
      expect(r.package.license).toBe("MIT");
      expect(r.security?.allVulnerabilityCount).toBe(0);
      expect(r.security?.vulnerabilityCount).toBe(
        facet === "security" ? undefined : 1,
      );
      if (facet === "security") {
        expect(r.lifecycle).toBeDefined();
        expect(r.package.registryRepository?.id).toBe("npm");
        expect(r.package.registryRepositoryError).toBeUndefined();
      } else {
        expect(r.lifecycle).toBeDefined();
        expect(r.package.registryRepository).toBeUndefined();
        expect(r.package.registryRepositoryError).toBeDefined();
      }
      expect(r.securityError === undefined).toBe(facet !== "security");
      expect(JSON.stringify(r)).not.toContain("private provider response");
    },
  );
  it("keeps a selected-identity error fatal", async () => {
    const b = fixture();
    b.data.packageOverview!.selectedVersion = null;
    b.errors = [
      {
        message: "Release metadata is unavailable",
        path: ["packageOverview", "releaseSelection", "resolvedVersion"],
        extensions: { code: "RATE_LIMITED" },
      },
    ];
    await expect(setup(b).run()).rejects.toMatchObject({
      graphqlCode: "RATE_LIMITED",
    });
  });
  it.each(["UNAUTHORIZED", "FORBIDDEN", "CLIENT_UPDATE_REQUIRED"])(
    "keeps %s fatal on optional facets",
    async (code) => {
      const b = fixture();
      b.errors = [
        {
          message: "blocked",
          path: ["packageOverview", "security"],
          extensions: { code },
        },
      ];
      const h = setup(b);
      await expect(h.run()).rejects.toThrow();
    },
  );
});

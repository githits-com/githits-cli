import { afterEach, beforeEach, describe, expect, it, mock } from "bun:test";
import { FetchTimeoutError } from "../shared/fetch-timeout.js";
import type { AdvisoryPublication } from "./advisory-publication.js";
import { defaultAdvisoryDetails } from "./advisory-test-helpers.js";
import {
  AuthenticationError,
  TermsAcceptanceRequiredError,
} from "./githits-service.js";
import {
  MalformedPackageIntelligenceResponseError,
  PackageIntelligenceAccessError,
  PackageIntelligenceBackendError,
  PackageIntelligenceDocumentationSectionUnresolvedError,
  PackageIntelligenceFeatureFlagRequiredError,
  PackageIntelligenceNetworkError,
  PackageIntelligenceServiceImpl,
  PackageIntelligenceTargetNotFoundError,
  PackageIntelligenceValidationError,
  PackageIntelligenceVersionNotFoundError,
} from "./package-intelligence-service.js";
import type { ServiceDiagnostics } from "./runtime-diagnostics.js";
import { abortDuringRequest, createMockTokenProvider } from "./test-helpers.js";
import { verifiedPaths } from "./upgrade-path-test-helpers.js";

function asFetchFn<T extends (...args: never[]) => unknown>(
  fn: T,
): typeof fetch {
  return fn as unknown as typeof fetch;
}

function jsonResponse(body: unknown, status = 200): Response {
  body = structuredClone(body);
  const security = (
    body as {
      data?: {
        packageVulnerabilities?: { security?: Record<string, unknown> };
      };
    }
  )?.data?.packageVulnerabilities?.security;
  if (security) {
    security.assessmentComplete ??= true;
    security.assessmentReasons ??= [];
    security.assessmentStatus ??= "AFFECTED";
    security.unknownVulnerabilityCount ??= 0;
    security.related ??= {
      entries: [],
      pageInfo: { hasNextPage: false, endCursor: null, totalCount: 0 },
    };
    security.bundledAdvisoryGroups ??= [];
    security.coverageGaps ??= [];
    const rows =
      (security.advisories as { entries?: Array<Record<string, unknown>> })
        ?.entries ?? [];
    for (const row of rows) {
      row.relationship ??= "PACKAGE";
      row.assessmentComplete ??= true;
    }
  }
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function createDiagnostics(
  enabledArea: string,
  events: Array<{ area: string; event: Record<string, unknown> }>,
): ServiceDiagnostics {
  return {
    withOperation: async <T>(_name: string, operation: () => Promise<T>) =>
      operation(),
    isEnabled: (area) => area === enabledArea,
    debug: (area, event) => events.push({ area, event }),
  };
}

const HAPPY_BODY = {
  data: {
    packageInfo: {
      package: {
        name: "express",
        registry: "NPM",
        description: "Fast web framework",
        latestVersion: "4.18.2",
        latestVersionPublishedAt: "2023-05-28T00:00:00Z",
        versionCount: 42,
        downloadsRefreshedAt: "2024-06-15T00:00:00Z",
        homepage: "https://expressjs.com",
        repositoryUrl: "https://github.com/expressjs/express",
        downloadsLastMonth: 86_000_000,
        downloadsTotal: null,
        githubRepository: {
          stargazersCount: 63_400,
          forksCount: 14_300,
          openIssuesCount: 123,
          archived: false,
          language: "JavaScript",
          topics: ["framework", "http", "middleware"],
          pushedAt: "2024-05-10T00:00:00Z",
        },
      },
      advisoryHistory: {
        total: 5,
        recent: [
          {
            osvId: "GHSA-xxxx-xxxx-xxxx",
            summary: "Open redirect",
            severityScore: 7.5,
            publishedAt: "2024-06-01T00:00:00Z",
          },
        ],
      },
      selectedVersion: {
        requestedVersion: null,
        isLatest: true,
        resolvedVersion: "4.18.2",
        publishedAt: "2023-05-28T00:00:00Z",
        recentChangelogs: [
          {
            version: "4.18.2",
            publishedAt: "2023-05-28T00:00:00Z",
            body: "Bug fixes",
          },
        ],
        licenseInfo: {
          displayValue: "MIT",
          releaseValue: "MIT",
          kind: "PUBLISHER_DECLARATION",
          status: "expression",
          scope: "RELEASE",
        },
      },
      security: {
        selectedVersionAffected: true,
        affectedVulnerabilityCount: 5,
        affectedSeveritySummary: {
          critical: 0,
          high: 5,
          medium: 0,
          low: 0,
          unscored: 0,
        },
        affectedMalwareCount: 0,
        undecidedBundledAdvisoryCount: 0,
        versionMatchedBundledAdvisoryCount: 0,
        versionMatchedBundledSeveritySummary: {
          critical: 0,
          high: 0,
          medium: 0,
          low: 0,
          unscored: 0,
        },
        unknownVulnerabilityCount: 0,
        assessmentStatus: "AFFECTED",
        assessmentComplete: true,
        assessmentReasons: [],
      },
    },
  },
};

describe("PackageIntelligenceServiceImpl", () => {
  const ENDPOINT = "https://pkgseer.dev";

  let originalFetch: typeof globalThis.fetch;

  beforeEach(() => {
    originalFetch = globalThis.fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it.each([
    ["NOT_FOUND", "NOT_FOUND"],
    ["A_FUTURE_STATUS", "A_FUTURE_STATUS"],
    [null, undefined],
  ])(
    "decodes repository availability %s in single and batch overviews",
    async (availability, expected) => {
      const observedAt = "2026-10-07T10:50:23.206841Z";
      const availabilityCheckedAt = "2026-12-26T02:03:57.975680Z";
      const body = structuredClone(HAPPY_BODY.data.packageInfo);
      Object.assign(body.package.githubRepository, {
        observedAt,
        availability,
        availabilityCheckedAt: availability && availabilityCheckedAt,
      });
      const queries: string[] = [];
      const service = new PackageIntelligenceServiceImpl(
        ENDPOINT,
        createMockTokenProvider(),
        asFetchFn(
          mock((_url: unknown, init?: RequestInit) => {
            const { query } = JSON.parse(String(init?.body));
            queries.push(query);
            return Promise.resolve(
              jsonResponse({
                data: query.includes("packageInfoBatch")
                  ? { packageInfoBatch: [{ info: body }] }
                  : { packageInfo: body },
              }),
            );
          }),
        ),
      );
      const target = { registry: "NPM", packageName: "express" } as const;
      // Compact text renders the status, so it is selected in every mode.
      const single = await service.packageSummary({
        ...target,
        includeVerboseFields: false,
      });
      const [item] = await service.packageSummaryBatch({
        targets: [target],
        includeVerboseFields: false,
      });
      if (!item || !("info" in item)) throw new Error("Expected batch info");
      for (const { package: pkg } of [single, item.info]) {
        expect(pkg.githubRepository).toMatchObject({ observedAt });
        expect(pkg.githubRepository?.availability).toBe(expected);
        expect(pkg.githubRepository?.availabilityCheckedAt).toBe(
          expected && availabilityCheckedAt,
        );
      }
      expect(queries).toHaveLength(2);
      for (const query of queries)
        expect(query).toMatch(
          /githubRepository \{[^}]*\bobservedAt\s+availability\s+availabilityCheckedAt\s*\}/,
        );
    },
  );

  it.each([
    ["text", { includeVerboseFields: false }],
    ["compact JSON", { includeVerboseFields: true, compactJson: true }],
    ["full evidence", { includeVerboseFields: true }],
  ] as const)(
    "selects repository availability in a single overview for %s",
    async (_mode, fields) => {
      const queries: string[] = [];
      const wire = mock((_url: unknown, init?: RequestInit) => {
        queries.push(JSON.parse(String(init?.body)).query);
        return Promise.resolve(jsonResponse(HAPPY_BODY));
      });
      await new PackageIntelligenceServiceImpl(
        ENDPOINT,
        createMockTokenProvider(),
        asFetchFn(wire),
      ).packageSummary({ registry: "NPM", packageName: "express", ...fields });
      expect(queries).toHaveLength(1);
      expect(queries[0]).toMatch(
        /githubRepository \{[^}]*\bobservedAt\s+availability\s+availabilityCheckedAt\s*\}/,
      );
    },
  );

  it("maps a happy-path response to PackageSummary", async () => {
    const fetchFn = mock(() => Promise.resolve(jsonResponse(HAPPY_BODY)));
    const service = new PackageIntelligenceServiceImpl(
      ENDPOINT,
      createMockTokenProvider(),
      asFetchFn(fetchFn),
    );

    const result = await service.packageSummary({
      registry: "NPM",
      packageName: "express",
    });

    expect(result.package.name).toBe("express");
    expect(result.package.latestVersion).toBe("4.18.2");
    expect(result.package.versionCount).toBe(42);
    expect(result.package.downloadsRefreshedAt).toBe("2024-06-15T00:00:00Z");
    expect(result.package.downloadsLastMonth).toBe(86_000_000);
    expect(result.package.githubRepository?.stargazersCount).toBe(63_400);
    expect(result.security?.vulnerabilityCount).toBe(5);
    expect(result.security?.allVulnerabilityCount).toBe(5);
    expect(result.latestChangelogs?.[0]?.version).toBe("4.18.2");
  });

  it.each([12345, 0, null])(
    "preserves Pub monthly count wire value %s without another request",
    async (count) => {
      const body = {
        data: {
          packageInfo: {
            package: {
              registry: "PUB",
              name: "Synthetic_Pub",
              latestVersion: "1.2.3",
              downloadsLastMonth: count,
            },
            selectedVersion: {
              requestedVersion: null,
              isLatest: true,
              resolvedVersion: "1.2.3",
            },
          },
        },
      };
      const fetchFn = mock((_url: unknown, _init?: RequestInit) =>
        Promise.resolve(jsonResponse(body)),
      );
      const service = new PackageIntelligenceServiceImpl(
        ENDPOINT,
        createMockTokenProvider(),
        asFetchFn(fetchFn),
      );
      const result = await service.packageSummary({
        registry: "PUB",
        packageName: "Synthetic_Pub",
      });
      expect(result.package).toMatchObject({
        registry: "pub",
        name: "Synthetic_Pub",
        latestVersion: "1.2.3",
      });
      expect(result.package.downloadsLastMonth).toBe(count ?? undefined);
      expect(fetchFn).toHaveBeenCalledTimes(1);
      const request = JSON.parse(String(fetchFn.mock.calls[0]?.[1]?.body));
      expect(request.variables).toMatchObject({
        registry: "PUB",
        name: "Synthetic_Pub",
      });
    },
  );

  it("preserves zero values for summary metadata", async () => {
    const body = {
      data: {
        packageInfo: {
          package: {
            name: "new-package",
            registry: "NPM",
            latestVersion: "0.0.1",
            versionCount: 0,
            downloadsRefreshedAt: null,
          },
          selectedVersion: {
            requestedVersion: null,
            isLatest: false,
            resolvedVersion: "0.0.1",
          },
          advisoryHistory: { total: 0 },
        },
      },
    };
    const fetchFn = mock(() => Promise.resolve(jsonResponse(body)));
    const service = new PackageIntelligenceServiceImpl(
      ENDPOINT,
      createMockTokenProvider(),
      asFetchFn(fetchFn),
    );

    const result = await service.packageSummary({
      registry: "NPM",
      packageName: "new-package",
    });

    expect(result.package.versionCount).toBe(0);
    expect(result.package.downloadsRefreshedAt).toBeUndefined();
    expect(result.security?.allVulnerabilityCount).toBe(0);
  });

  it("preserves null blocks (security / github absent)", async () => {
    const body = {
      data: {
        packageInfo: {
          package: {
            name: "obscure",
            latestVersion: "0.0.1",
            description: null,
            registry: "PYPI",
            latestVersionPublishedAt: null,
            homepage: null,
            repositoryUrl: null,
            downloadsLastMonth: null,
            downloadsTotal: null,
            githubRepository: null,
          },
          security: null,
          selectedVersion: {
            requestedVersion: null,
            isLatest: false,
            resolvedVersion: "0.0.1",
          },
        },
      },
    };

    const fetchFn = mock(() => Promise.resolve(jsonResponse(body)));
    const service = new PackageIntelligenceServiceImpl(
      ENDPOINT,
      createMockTokenProvider(),
      asFetchFn(fetchFn),
    );

    const result = await service.packageSummary({
      registry: "PYPI",
      packageName: "obscure",
    });

    expect(result.package.name).toBe("obscure");
    expect(result.package.githubRepository).toBeUndefined();
    expect(result.security).toBeUndefined();
    expect(result.latestChangelogs).toBeUndefined();
  });

  it("throws MalformedPackageIntelligenceResponseError when name is null", async () => {
    const body = {
      data: {
        packageInfo: {
          package: { name: null, registry: "NPM", latestVersion: "1.0.0" },
          security: null,
          selectedVersion: {
            requestedVersion: null,
            isLatest: false,
            resolvedVersion: "0.0.1",
          },
        },
      },
    };
    const fetchFn = mock(() => Promise.resolve(jsonResponse(body)));
    const service = new PackageIntelligenceServiceImpl(
      ENDPOINT,
      createMockTokenProvider(),
      asFetchFn(fetchFn),
    );

    await expect(
      service.packageSummary({ registry: "NPM", packageName: "x" }),
    ).rejects.toBeInstanceOf(MalformedPackageIntelligenceResponseError);
  });

  it("accepts a selected release when latestVersion is null", async () => {
    const body = {
      data: {
        packageInfo: {
          package: { name: "x", registry: "NPM", latestVersion: null },
          security: null,
          selectedVersion: {
            requestedVersion: null,
            isLatest: false,
            resolvedVersion: "1.0.0",
          },
        },
      },
    };
    const fetchFn = mock(() => Promise.resolve(jsonResponse(body)));
    const service = new PackageIntelligenceServiceImpl(
      ENDPOINT,
      createMockTokenProvider(),
      asFetchFn(fetchFn),
    );

    const result = await service.packageSummary({
      registry: "NPM",
      packageName: "x",
    });
    expect(result.package.version).toBe("1.0.0");
    expect(result.package.latestVersion).toBeUndefined();
  });

  it.each([
    ["missing", undefined],
    ["null", null],
  ])(
    "throws MalformedPackageIntelligenceResponseError when native advisory history total is %s",
    async (_label, total) => {
      const body = {
        data: {
          packageInfo: {
            package: { name: "x", registry: "NPM", latestVersion: "1.0.0" },
            selectedVersion: {
              requestedVersion: null,
              isLatest: true,
              resolvedVersion: "0.0.1",
            },
            advisoryHistory: { total },
          },
        },
      };
      const fetchFn = mock(() => Promise.resolve(jsonResponse(body)));
      const service = new PackageIntelligenceServiceImpl(
        ENDPOINT,
        createMockTokenProvider(),
        asFetchFn(fetchFn),
      );

      await expect(
        service.packageSummary({ registry: "NPM", packageName: "x" }),
      ).rejects.toBeInstanceOf(MalformedPackageIntelligenceResponseError);
    },
  );

  it("sends a single packageInfo query with registry + name vars and conditional details", async () => {
    let capturedBody: string | undefined;
    const fetchFn = mock((_url: string, init?: RequestInit) => {
      capturedBody = init?.body as string;
      return Promise.resolve(jsonResponse(HAPPY_BODY));
    });
    const service = new PackageIntelligenceServiceImpl(
      ENDPOINT,
      createMockTokenProvider(),
      asFetchFn(fetchFn),
    );

    await service.packageSummary({ registry: "NPM", packageName: "express" });

    expect(capturedBody).toBeDefined();
    const parsed = JSON.parse(capturedBody ?? "{}");
    expect(parsed.query).toContain(
      "packageInfo(registry: $registry, name: $name, version: $version)",
    );
    expect(parsed.query).toContain(
      "corpusChecks { corpus state acquisitionStatus lastSuccessAt lastFullSuccessAt }",
    );
    expect(parsed.query).toContain("identifiedExpression");
    expect(parsed.query).not.toContain("publishedArtifacts");
    expect(parsed.query).not.toContain("packageSummary");
    expect(parsed.query).toContain(
      "recentChangelogs(limit: 3) @include(if: $includeVerboseFields)",
    );
    expect(parsed.query).toMatch(
      /nativeAdvisoryHistory\s*{\s*total\s+recent @include\(if: \$includeVerboseFields\)/,
    );
    expect(parsed.query).toContain(
      "versionCount @include(if: $includeVerboseFields)",
    );
    expect(parsed.query).toContain(
      "downloadsRefreshedAt @include(if: $includeVerboseFields)",
    );
    expect(parsed.query).not.toContain("quickstart");
    expect(parsed.query).not.toContain("installCommand");
    expect(parsed.query).not.toContain("usageExample");
    expect(parsed.variables).toEqual({
      registry: "NPM",
      name: "express",
      includeVerboseFields: true,
    });
  });

  it("can skip verbose packageInfo fields", async () => {
    let capturedBody: string | undefined;
    const fetchFn = mock((_url: string, init?: RequestInit) => {
      capturedBody = init?.body as string;
      return Promise.resolve(jsonResponse(HAPPY_BODY));
    });
    const service = new PackageIntelligenceServiceImpl(
      ENDPOINT,
      createMockTokenProvider(),
      asFetchFn(fetchFn),
    );

    await service.packageSummary({
      registry: "NPM",
      packageName: "express",
      includeVerboseFields: false,
    });

    const parsed = JSON.parse(capturedBody ?? "{}");
    expect(parsed.query).not.toMatch(
      /identifiedExpression|publisherEvidence|publishedArtifacts/,
    );
    expect(parsed.variables.includeVerboseFields).toBe(false);
    expect(parsed.query).toContain(
      "versionCount @include(if: $includeVerboseFields)",
    );
    expect(parsed.query).toContain(
      "downloadsRefreshedAt @include(if: $includeVerboseFields)",
    );
  });

  it("sends Bearer token and hits the correct URL", async () => {
    let capturedUrl: string | undefined;
    let capturedAuth: string | undefined;
    const fetchFn = mock((url: string, init?: RequestInit) => {
      capturedUrl = url;
      capturedAuth = (init?.headers as Record<string, string>)?.Authorization;
      return Promise.resolve(jsonResponse(HAPPY_BODY));
    });
    const service = new PackageIntelligenceServiceImpl(
      "https://pkgseer.dev/",
      createMockTokenProvider({
        getToken: mock(() => Promise.resolve("tok-123")),
      }),
      asFetchFn(fetchFn),
    );

    await service.packageSummary({ registry: "NPM", packageName: "express" });

    expect(capturedUrl).toBe("https://pkgseer.dev/api/graphql");
    expect(capturedAuth).toBe("Bearer tok-123");
  });

  it("classifies HTTP 401 as AuthenticationError and triggers token refresh", async () => {
    let callCount = 0;
    const fetchFn = mock(() => {
      callCount++;
      if (callCount === 1) {
        return Promise.resolve(
          new Response(JSON.stringify({ detail: "unauthorized" }), {
            status: 401,
            headers: { "Content-Type": "application/json" },
          }),
        );
      }
      return Promise.resolve(jsonResponse(HAPPY_BODY));
    });
    const refreshed = mock(() => Promise.resolve("new-token"));
    const tokenProvider = createMockTokenProvider({
      getToken: mock(() => Promise.resolve("old-token")),
      forceRefresh: refreshed,
    });

    const service = new PackageIntelligenceServiceImpl(
      ENDPOINT,
      tokenProvider,
      asFetchFn(fetchFn),
    );

    const result = await service.packageSummary({
      registry: "NPM",
      packageName: "express",
    });

    expect(refreshed).toHaveBeenCalledTimes(1);
    expect(result.package.name).toBe("express");
  });

  it("propagates AuthenticationError when no refreshed token is available", async () => {
    const fetchFn = mock(() =>
      Promise.resolve(
        new Response("{}", {
          status: 401,
          headers: { "Content-Type": "application/json" },
        }),
      ),
    );
    const tokenProvider = createMockTokenProvider({
      getToken: mock(() => Promise.resolve("token")),
      forceRefresh: mock(() => Promise.resolve(undefined)),
    });

    const service = new PackageIntelligenceServiceImpl(
      ENDPOINT,
      tokenProvider,
      asFetchFn(fetchFn),
    );

    await expect(
      service.packageSummary({ registry: "NPM", packageName: "express" }),
    ).rejects.toBeInstanceOf(AuthenticationError);
  });

  it("GraphQL-level UNAUTHORIZED (on 2xx response) still triggers token refresh", async () => {
    let callCount = 0;
    const fetchFn = mock(() => {
      callCount++;
      if (callCount === 1) {
        return Promise.resolve(
          jsonResponse({
            errors: [
              { message: "unauthorized", extensions: { code: "UNAUTHORIZED" } },
            ],
          }),
        );
      }
      return Promise.resolve(jsonResponse(HAPPY_BODY));
    });
    const refreshed = mock(() => Promise.resolve("new-token"));
    const tokenProvider = createMockTokenProvider({
      getToken: mock(() => Promise.resolve("old-token")),
      forceRefresh: refreshed,
    });

    const service = new PackageIntelligenceServiceImpl(
      ENDPOINT,
      tokenProvider,
      asFetchFn(fetchFn),
    );

    const result = await service.packageSummary({
      registry: "NPM",
      packageName: "express",
    });

    expect(refreshed).toHaveBeenCalledTimes(1);
    expect(result.package.name).toBe("express");
  });

  it("refreshes and retries once for GraphQL terms gating", async () => {
    let callCount = 0;
    const fetchFn = mock(() => {
      callCount++;
      if (callCount === 1) {
        return Promise.resolve(
          jsonResponse({
            errors: [
              {
                message: "Terms acceptance required",
                extensions: { code: "TERMS_ACCEPTANCE_REQUIRED" },
              },
            ],
          }),
        );
      }
      return Promise.resolve(jsonResponse(HAPPY_BODY));
    });
    const refreshed = mock(() => Promise.resolve("new-token"));
    const service = new PackageIntelligenceServiceImpl(
      ENDPOINT,
      createMockTokenProvider({ forceRefresh: refreshed }),
      asFetchFn(fetchFn),
    );

    const result = await service.packageSummary({
      registry: "NPM",
      packageName: "express",
    });

    expect(result.package.name).toBe("express");
    expect(refreshed).toHaveBeenCalledTimes(1);
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it("recognises the canonical terms-required HTTP 403 contract", async () => {
    const fetchFn = mock(() =>
      Promise.resolve(
        jsonResponse(
          {
            errors: [
              {
                message: "Terms acceptance required",
                extensions: {
                  code: "TERMS_ACCEPTANCE_REQUIRED",
                  terms_url: "https://githits.com/legal/terms-of-service/",
                  acceptance_url:
                    "https://acceptance.example.test/settings/privacy",
                },
              },
            ],
          },
          403,
        ),
      ),
    );
    const service = new PackageIntelligenceServiceImpl(
      ENDPOINT,
      createMockTokenProvider({
        forceRefresh: mock(() => Promise.resolve(undefined)),
      }),
      asFetchFn(fetchFn),
    );

    await expect(
      service.packageSummary({ registry: "NPM", packageName: "express" }),
    ).rejects.toBeInstanceOf(TermsAcceptanceRequiredError);
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it("classifies 403 as PackageIntelligenceAccessError", async () => {
    const fetchFn = mock(() =>
      Promise.resolve(jsonResponse({ detail: "no access" }, 403)),
    );
    const service = new PackageIntelligenceServiceImpl(
      ENDPOINT,
      createMockTokenProvider(),
      asFetchFn(fetchFn),
    );

    await expect(
      service.packageSummary({ registry: "NPM", packageName: "x" }),
    ).rejects.toBeInstanceOf(PackageIntelligenceAccessError);
  });

  it("classifies GraphQL FEATURE_FLAG_REQUIRED as PackageIntelligenceFeatureFlagRequiredError", async () => {
    const fetchFn = mock(() =>
      Promise.resolve(
        jsonResponse({
          errors: [
            {
              message: "flag missing",
              extensions: { code: "FEATURE_FLAG_REQUIRED" },
            },
          ],
        }),
      ),
    );
    const service = new PackageIntelligenceServiceImpl(
      ENDPOINT,
      createMockTokenProvider(),
      asFetchFn(fetchFn),
    );

    await expect(
      service.packageSummary({ registry: "NPM", packageName: "x" }),
    ).rejects.toBeInstanceOf(PackageIntelligenceFeatureFlagRequiredError);
  });

  it("classifies GraphQL NOT_FOUND as PackageIntelligenceTargetNotFoundError", async () => {
    const fetchFn = mock(() =>
      Promise.resolve(
        jsonResponse({
          errors: [
            { message: "no such package", extensions: { code: "NOT_FOUND" } },
          ],
        }),
      ),
    );
    const service = new PackageIntelligenceServiceImpl(
      ENDPOINT,
      createMockTokenProvider(),
      asFetchFn(fetchFn),
    );

    await expect(
      service.packageSummary({ registry: "NPM", packageName: "ghost" }),
    ).rejects.toBeInstanceOf(PackageIntelligenceTargetNotFoundError);
  });

  it.each([
    [
      "PACKAGE_NOT_FOUND with the withdrawal reason",
      "PACKAGE_NOT_FOUND",
      "registry_withdrawn",
      "registry_withdrawn",
    ],
    [
      "PACKAGE_NOT_FOUND with another reason",
      "PACKAGE_NOT_FOUND",
      "other",
      undefined,
    ],
    [
      "NOT_FOUND with the withdrawal reason",
      "NOT_FOUND",
      "registry_withdrawn",
      undefined,
    ],
    [
      "PACKAGE_NOT_FOUND without a reason",
      "PACKAGE_NOT_FOUND",
      undefined,
      undefined,
    ],
  ] as const)(
    "retains registry withdrawal only for %s",
    async (_label, code, reason, expectedReason) => {
      const fetchFn = mock(() =>
        Promise.resolve(
          jsonResponse({
            errors: [
              {
                message:
                  "Package withdrawn from registry; confirm a replacement.",
                extensions: {
                  code,
                  ...(reason ? { reason } : {}),
                },
              },
            ],
          }),
        ),
      );
      const service = new PackageIntelligenceServiceImpl(
        ENDPOINT,
        createMockTokenProvider(),
        asFetchFn(fetchFn),
      );

      try {
        await service.packageSummary({
          registry: "NPM",
          packageName: "ghost",
        });
        throw new Error("expected package target error");
      } catch (error) {
        expect(error).toBeInstanceOf(PackageIntelligenceTargetNotFoundError);
        expect(error).toMatchObject({
          message: "Package withdrawn from registry; confirm a replacement.",
          reason: expectedReason,
        });
      }
    },
  );

  it("classifies GraphQL VALIDATION_ERROR as PackageIntelligenceValidationError", async () => {
    const fetchFn = mock(() =>
      Promise.resolve(
        jsonResponse({
          errors: [
            {
              message: "bad input",
              extensions: { code: "VALIDATION_ERROR" },
            },
          ],
        }),
      ),
    );
    const service = new PackageIntelligenceServiceImpl(
      ENDPOINT,
      createMockTokenProvider(),
      asFetchFn(fetchFn),
    );

    await expect(
      service.packageSummary({ registry: "NPM", packageName: "x" }),
    ).rejects.toBeInstanceOf(PackageIntelligenceValidationError);
  });

  it("classifies GraphQL schema mismatch as backend protocol error", async () => {
    const fetchFn = mock(() =>
      Promise.resolve(
        jsonResponse({
          errors: [
            {
              message: 'Cannot query field "packageInfo" on type "Query".',
              extensions: { code: "GRAPHQL_VALIDATION_FAILED" },
            },
          ],
        }),
      ),
    );
    const service = new PackageIntelligenceServiceImpl(
      ENDPOINT,
      createMockTokenProvider(),
      asFetchFn(fetchFn),
    );

    await expect(
      service.packageSummary({ registry: "NPM", packageName: "x" }),
    ).rejects.toMatchObject({
      name: "PackageIntelligenceBackendError",
      message: expect.stringContaining("Backend protocol mismatch"),
    });
  });

  it("exposes GraphQL schema mismatch details when pkg-graphql debug is enabled", async () => {
    const events: Array<{ area: string; event: Record<string, unknown> }> = [];
    const fetchFn = mock(() =>
      Promise.resolve(
        jsonResponse({
          errors: [
            {
              message: 'Cannot query field "packageInfo" on type "Query".',
              extensions: { code: "GRAPHQL_VALIDATION_FAILED" },
            },
          ],
        }),
      ),
    );
    const service = new PackageIntelligenceServiceImpl(
      ENDPOINT,
      createMockTokenProvider(),
      asFetchFn(fetchFn),
      {
        diagnostics: createDiagnostics("pkg-graphql", events),
      },
    );

    await expect(
      service.packageSummary({ registry: "NPM", packageName: "x" }),
    ).rejects.toMatchObject({
      name: "PackageIntelligenceBackendError",
      message: 'Cannot query field "packageInfo" on type "Query".',
    });
    expect(events).toEqual([
      {
        area: "pkg-graphql",
        event: {
          event: "graphql-schema-mismatch",
          code: "GRAPHQL_VALIDATION_FAILED",
          message: 'Cannot query field "packageInfo" on type "Query".',
        },
      },
    ]);
  });

  it("honors explicit backend CLIENT_UPDATE_REQUIRED errors", async () => {
    const fetchFn = mock(() =>
      Promise.resolve(
        jsonResponse({
          errors: [
            {
              message: "Client version is no longer supported.",
              extensions: { code: "CLIENT_UPDATE_REQUIRED" },
            },
          ],
        }),
      ),
    );
    const service = new PackageIntelligenceServiceImpl(
      ENDPOINT,
      createMockTokenProvider(),
      asFetchFn(fetchFn),
    );

    await expect(
      service.packageSummary({ registry: "NPM", packageName: "x" }),
    ).rejects.toMatchObject({ name: "ClientUpdateRequiredError" });
  });

  it.each([
    {
      status: 502,
      body: "<html>Cloudflare error page</html>",
      contentType: "text/html",
    },
    { status: 504, body: "Gateway Timeout", contentType: "text/plain" },
  ])(
    "does not expose a non-JSON HTTP $status body",
    async ({ status, body, contentType }) => {
      const fetchFn = mock(() =>
        Promise.resolve(
          new Response(body, {
            status,
            headers: { "Content-Type": contentType },
          }),
        ),
      );
      const service = new PackageIntelligenceServiceImpl(
        ENDPOINT,
        createMockTokenProvider(),
        asFetchFn(fetchFn),
      );

      try {
        await service.packageSummary({ registry: "NPM", packageName: "x" });
        throw new Error("expected backend error");
      } catch (error) {
        expect(error).toBeInstanceOf(PackageIntelligenceBackendError);
        expect(error).toMatchObject({
          status,
          message: `Server error (${status})`,
        });
      }
    },
  );

  it("classifies malformed JSON body (non-GraphQL shape) as MalformedPackageIntelligenceResponseError", async () => {
    const fetchFn = mock(() =>
      Promise.resolve(
        new Response("not-json", {
          status: 200,
          headers: { "Content-Type": "text/plain" },
        }),
      ),
    );
    const service = new PackageIntelligenceServiceImpl(
      ENDPOINT,
      createMockTokenProvider(),
      asFetchFn(fetchFn),
    );

    await expect(
      service.packageSummary({ registry: "NPM", packageName: "x" }),
    ).rejects.toBeInstanceOf(MalformedPackageIntelligenceResponseError);
  });

  it("classifies `data: null` without errors as MalformedPackageIntelligenceResponseError", async () => {
    const fetchFn = mock(() => Promise.resolve(jsonResponse({ data: null })));
    const service = new PackageIntelligenceServiceImpl(
      ENDPOINT,
      createMockTokenProvider(),
      asFetchFn(fetchFn),
    );

    await expect(
      service.packageSummary({ registry: "NPM", packageName: "x" }),
    ).rejects.toBeInstanceOf(MalformedPackageIntelligenceResponseError);
  });

  it("wraps fetch rejections as PackageIntelligenceNetworkError preserving cause", async () => {
    const cause = new Error("ENOTFOUND");
    const fetchFn = mock(() => Promise.reject(cause));
    const service = new PackageIntelligenceServiceImpl(
      ENDPOINT,
      createMockTokenProvider(),
      asFetchFn(fetchFn),
    );

    try {
      await service.packageSummary({ registry: "NPM", packageName: "x" });
      throw new Error("expected network error");
    } catch (error) {
      expect(error).toBeInstanceOf(PackageIntelligenceNetworkError);
      expect((error as PackageIntelligenceNetworkError).cause).toBeDefined();
    }
  });

  it("classifies client-side timeouts as PackageIntelligenceBackendError TIMEOUT", async () => {
    const fetchFn = mock(() => Promise.reject(new FetchTimeoutError(1)));
    const service = new PackageIntelligenceServiceImpl(
      ENDPOINT,
      createMockTokenProvider(),
      asFetchFn(fetchFn),
    );

    try {
      await service.packageSummary({ registry: "NPM", packageName: "x" });
      throw new Error("expected timeout error");
    } catch (error) {
      expect(error).toBeInstanceOf(PackageIntelligenceBackendError);
      expect((error as PackageIntelligenceBackendError).graphqlCode).toBe(
        "TIMEOUT",
      );
      expect((error as PackageIntelligenceBackendError).retryable).toBe(true);
    }
  });
});

// --------------------------------------------------------------------
// packageVulnerabilities
// --------------------------------------------------------------------

const VULNS_HAPPY_BODY = {
  data: {
    packageVulnerabilities: {
      package: { name: "express", registry: "NPM", version: "4.18.0" },
      security: {
        source: null,
        affectedVulnerabilityCount: 2,
        nonAffectingVulnerabilityCount: 3,
        allVulnerabilityCount: 5,
        currentVersionAffected: true,
        ...verifiedPaths("4.18.2"),
        advisories: {
          entries: [
            {
              osvId: "GHSA-xxxx-xxxx-xxxx",
              sourcePublisher: "OSV",
              summary: "Open redirect",
              severityScore: 7.5,
              severityType: "CVSS_V3",
              affectedVersionRanges: [">= 4.0.0, < 4.18.2"],
              affectedVersionRangesCount: 1,
              affectedVersionRangesTruncated: false,
              fixedInVersions: ["4.18.2"],
              publishedAt: "2024-06-01T00:00:00Z",
              modifiedAt: null,
              withdrawnAt: null,
              aliases: ["CVE-2024-1234"],
              isMalicious: false,
              affectsInspectedVersion: true,
              matchedAffectedVersionRanges: [">= 4.0.0, < 4.18.2"],
              duplicateIds: [],
            },
            {
              osvId: "GHSA-mmmm-mmmm-mmmm",
              sourcePublisher: "OSV",
              summary: "Malicious impersonator",
              severityScore: null,
              severityType: null,
              affectedVersionRanges: [">= 4.17.0, < 4.18.1"],
              affectedVersionRangesCount: 1,
              affectedVersionRangesTruncated: false,
              fixedInVersions: [],
              publishedAt: "2024-07-10T00:00:00Z",
              modifiedAt: null,
              withdrawnAt: null,
              aliases: [],
              isMalicious: true,
              affectsInspectedVersion: true,
              matchedAffectedVersionRanges: [">= 4.17.0, < 4.18.1"],
              duplicateIds: [],
            },
          ],
          pageInfo: { hasNextPage: false, endCursor: null, totalCount: 2 },
        },
      },
    },
  },
};

const TRANSITIVE_AUDIT_BODY = {
  data: {
    packageDependencies: {
      package: { name: "express", registry: "NPM", version: "4.18.0" },
      dependencies: {
        transitive: {
          vulnerabilitySummary: {
            affected: { totalVulnerabilities: 2 },
            nonAffecting: { totalVulnerabilities: 0 },
            unknown: { totalVulnerabilities: 0 },
            combined: { totalVulnerabilities: 2 },
            totalPackagesAnalyzed: 4,
            calculatedAt: "2025-01-01T00:00:00Z",
            packages: [
              {
                registry: "NPM",
                name: "cookie",
                affectedCount: 2,
                nonAffectingCount: 0,
                unknownCount: 0,
                totalCount: 2,
                advisoryOccurrences: [
                  {
                    version: "0.7.0",
                    affectsResolvedVersion: true,
                    matchedAffectedVersionRanges: [">= 0.0.0, < 0.7.1"],
                    fixVersionsAboveResolved: ["0.7.1"],
                    nearestFixedVersion: "0.7.1",
                    advisory: {
                      osvId: "GHSA-cookie-1111-1111",
                      summary: "Cookie issue",
                      severityScore: 7.5,
                      publishedAt: "2024-01-01T00:00:00Z",
                      modifiedAt: null,
                      aliases: ["CVE-2024-1111"],
                      isMalicious: false,
                    },
                  },
                  {
                    version: "0.7.0",
                    affectsResolvedVersion: true,
                    matchedAffectedVersionRanges: [">= 0.0.0, < 0.7.2"],
                    fixVersionsAboveResolved: ["0.7.2"],
                    nearestFixedVersion: "0.7.2",
                    advisory: {
                      osvId: "GHSA-cookie-2222-2222",
                      summary: "Another cookie issue",
                      severityScore: null,
                      publishedAt: "2024-02-01T00:00:00Z",
                      modifiedAt: null,
                      aliases: [],
                      isMalicious: true,
                    },
                  },
                ],
              },
              {
                registry: "NPM",
                name: "clean-package",
                affectedCount: 0,
                nonAffectingCount: 0,
                unknownCount: 0,
                totalCount: 0,
                advisoryOccurrences: [],
              },
            ],
          },
        },
      },
    },
  },
};

interface MutableTransitiveAuditOccurrence {
  affectsResolvedVersion: boolean;
  matchedAffectedVersionRanges: string[];
  fixVersionsAboveResolved: string[];
  nearestFixedVersion?: string | null;
  advisory: {
    osvId: string;
    advisoryPublications?: AdvisoryPublication[];
    affectedVersionRanges?: string[] | null;
    fixedInVersions?: string[] | null;
  };
}

interface MutableTransitiveAuditPackage {
  affectedCount: number;
  nonAffectingCount: number;
  unknownCount: number;
  totalCount: number;
  advisoryOccurrences: MutableTransitiveAuditOccurrence[];
}

interface MutableTransitiveAuditSummary {
  affected: { totalVulnerabilities: number };
  nonAffecting: { totalVulnerabilities: number };
  unknown: { totalVulnerabilities: number };
  combined: { totalVulnerabilities: number };
  totalPackagesAnalyzed: number;
  packages: MutableTransitiveAuditPackage[];
}

interface MutableTransitiveAuditBody {
  data: {
    packageDependencies: {
      package: {
        name: string;
        registry: string;
        version: string;
      };
      dependencies: {
        transitive: {
          vulnerabilitySummary?: MutableTransitiveAuditSummary;
        };
      };
    };
  };
}

function mutableTransitiveAuditBody(): MutableTransitiveAuditBody {
  return structuredClone(TRANSITIVE_AUDIT_BODY) as MutableTransitiveAuditBody;
}

function mutableTransitiveAuditSummary(
  body: MutableTransitiveAuditBody,
): MutableTransitiveAuditSummary {
  const summary =
    body.data.packageDependencies.dependencies.transitive.vulnerabilitySummary;
  if (!summary) throw new Error("fixture missing vulnerability summary");
  return summary;
}

function mutableFirstAuditPackage(
  body: MutableTransitiveAuditBody,
): MutableTransitiveAuditPackage {
  const pkg = mutableTransitiveAuditSummary(body).packages[0];
  if (!pkg) throw new Error("fixture missing vulnerable package");
  return pkg;
}

function mutableFirstAuditOccurrence(
  body: MutableTransitiveAuditBody,
): MutableTransitiveAuditOccurrence {
  const occurrence = mutableFirstAuditPackage(body).advisoryOccurrences[0];
  if (!occurrence) throw new Error("fixture missing advisory occurrence");
  return occurrence;
}

describe("PackageIntelligenceServiceImpl.packageVulnerabilities", () => {
  const ENDPOINT = "https://pkgseer.dev";
  let originalFetch: typeof globalThis.fetch;

  function createAuditService(auditBody: unknown) {
    const fetchFn = mock((_url: string, init?: RequestInit) => {
      const body = JSON.parse((init?.body as string | undefined) ?? "{}");
      if (body.query.includes("PackageTransitiveVulnerabilityAudit")) {
        return Promise.resolve(jsonResponse(auditBody));
      }
      return Promise.resolve(jsonResponse(VULNS_HAPPY_BODY));
    });
    return {
      fetchFn,
      service: new PackageIntelligenceServiceImpl(
        ENDPOINT,
        createMockTokenProvider(),
        asFetchFn(fetchFn),
      ),
    };
  }

  async function expectMalformedAudit(
    auditBody: unknown,
    includeTransitiveAdvisoryDetails = false,
  ): Promise<void> {
    const { service, fetchFn } = createAuditService(auditBody);
    await expect(
      service.packageVulnerabilities({
        registry: "NPM",
        packageName: "express",
        includeTransitive: true,
        ...(includeTransitiveAdvisoryDetails
          ? { includeTransitiveAdvisoryDetails: true }
          : {}),
      }),
    ).rejects.toBeInstanceOf(MalformedPackageIntelligenceResponseError);
    expect(fetchFn).toHaveBeenCalledTimes(2);
  }

  beforeEach(() => {
    originalFetch = globalThis.fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("retains required report assessment fields and absent optional row reasons", async () => {
    const { service } = createAuditService(TRANSITIVE_AUDIT_BODY);
    const result = await service.packageVulnerabilities({
      registry: "NPM",
      packageName: "express",
    });
    expect(result.security?.assessmentStatus).toBe("AFFECTED");
    expect(result.security?.unknownVulnerabilityCount).toBe(0);
    expect(
      result.security?.vulnerabilities?.[0]?.assessmentReasons,
    ).toBeUndefined();
  });

  it("requests and preserves future status and reason values in unknown scope", async () => {
    const body = structuredClone(VULNS_HAPPY_BODY);
    const security = body.data.packageVulnerabilities.security;
    Object.assign(security, {
      unknownVulnerabilityCount: 3,
      assessmentStatus: "FUTURE_STATUS",
    });
    Object.assign(security.advisories.entries[0]!, {
      assessmentStatus: "FUTURE_ADVISORY_STATUS",
      assessmentReasons: ["INVALID_RANGE", "FUTURE_REASON"],
      affectsInspectedVersion: false,
    });
    const fetchFn = mock(() => Promise.resolve(jsonResponse(body)));
    const service = new PackageIntelligenceServiceImpl(
      ENDPOINT,
      createMockTokenProvider(),
      asFetchFn(fetchFn),
    );
    const result = await service.packageVulnerabilities({
      registry: "PYPI",
      packageName: "torch",
      advisoryScope: "UNKNOWN",
    });
    expect(result.security?.unknownVulnerabilityCount).toBe(3);
    expect(result.security?.assessmentStatus).toBe("FUTURE_STATUS");
    expect(result.security?.vulnerabilities?.[0]?.assessmentStatus).toBe(
      "FUTURE_ADVISORY_STATUS",
    );
    expect(result.security?.vulnerabilities?.[0]?.assessmentReasons).toEqual([
      "INVALID_RANGE",
      "FUTURE_REASON",
    ]);
    const calls = fetchFn.mock.calls as unknown as Array<[string, RequestInit]>;
    const wire = JSON.parse(String(calls[0]?.[1]?.body));
    expect(wire.variables.scope).toBe("UNKNOWN");
    expect(wire.query).toContain("unknownVulnerabilityCount");
    expect(wire.query).toContain("assessmentStatus");
    expect(wire.query).toContain("assessmentReasons");
    expect(wire.query).not.toContain("unknownDetails");
  });

  it.each(["AFFECTED", "NON_AFFECTING", "UNKNOWN", "ALL"] as const)(
    "only gates reasons behind details for non-affecting occurrences: %s",
    async (scope) => {
      const body = mutableTransitiveAuditBody();
      const summary = mutableTransitiveAuditSummary(body);
      if (scope !== "AFFECTED") {
        summary.affected.totalVulnerabilities = 0;
        summary.nonAffecting.totalVulnerabilities =
          scope === "NON_AFFECTING" ? 2 : 0;
        summary.unknown.totalVulnerabilities =
          scope === "UNKNOWN" || scope === "ALL" ? 2 : 0;
      }
      for (const pkg of body.data.packageDependencies.dependencies.transitive
        .vulnerabilitySummary!.packages) {
        if (pkg.totalCount > 0 && scope !== "AFFECTED")
          Object.assign(pkg, {
            affectedCount: 0,
            nonAffectingCount: scope === "NON_AFFECTING" ? 2 : 0,
            unknownCount: scope === "UNKNOWN" || scope === "ALL" ? 2 : 0,
          });
        for (const row of pkg.advisoryOccurrences) {
          if (scope !== "AFFECTED") {
            Object.assign(row, {
              affectsResolvedVersion: false,
              matchedAffectedVersionRanges: [],
              fixVersionsAboveResolved: [],
              nearestFixedVersion: null,
              assessmentStatus:
                scope === "ALL" || scope === "UNKNOWN"
                  ? "UNKNOWN"
                  : "NON_AFFECTING",
            });
          }
        }
      }
      const { service, fetchFn } = createAuditService(body);
      const result = await service.packageVulnerabilities({
        registry: "NPM",
        packageName: "express",
        includeTransitive: true,
        advisoryScope: scope,
      });
      const calls = fetchFn.mock.calls as unknown as Array<
        [string, RequestInit]
      >;
      const query = JSON.parse(String(calls[1]?.[1]?.body)).query;
      expect(query.includes("assessmentStatus")).toBe(
        scope === "ALL" || scope === "UNKNOWN",
      );
      expect(query).toContain("assessmentReasons");
      expect(query.includes("assessmentReasons @include")).toBe(
        scope === "NON_AFFECTING",
      );
      if (scope === "ALL" || scope === "UNKNOWN")
        expect(
          result.transitive?.packages[0]?.occurrences[0]?.assessmentStatus,
        ).toBe("UNKNOWN");
    },
  );

  it("rejects affected occurrences under UNKNOWN scope", async () => {
    const body = mutableTransitiveAuditBody();
    const summary = mutableTransitiveAuditSummary(body);
    summary.affected.totalVulnerabilities = 0;
    summary.unknown.totalVulnerabilities = 2;
    Object.assign(summary.packages[0]!, { affectedCount: 0, unknownCount: 2 });
    const { service } = createAuditService(body);
    await expect(
      service.packageVulnerabilities({
        registry: "NPM",
        packageName: "express",
        includeTransitive: true,
        advisoryScope: "UNKNOWN",
      }),
    ).rejects.toBeInstanceOf(MalformedPackageIntelligenceResponseError);
  });

  it("drops an unknown-only package in affected scope without dropping its summary count", async () => {
    const body = mutableTransitiveAuditBody();
    const summary = mutableTransitiveAuditSummary(body);
    summary.unknown.totalVulnerabilities = 3;
    summary.combined.totalVulnerabilities = 5;
    Object.assign(summary.packages[1]!, {
      affectedCount: 0,
      nonAffectingCount: 0,
      unknownCount: 3,
      totalCount: 3,
    });
    const { service } = createAuditService(body);
    const result = await service.packageVulnerabilities({
      registry: "NPM",
      packageName: "express",
      includeTransitive: true,
    });
    expect(result.transitive).toMatchObject({
      affectedCount: 2,
      unknownCount: 3,
      totalCount: 5,
      packageCount: 1,
      occurrenceCount: 2,
    });
    expect(result.transitive!.packages.map((pkg) => pkg.name)).toEqual([
      "cookie",
    ]);
  });

  it.each(["affected", "nonAffecting", "unknown", "combined"] as const)(
    "requires all four summary count fields, including %s",
    async (field) => {
      const body = mutableTransitiveAuditBody();
      Reflect.deleteProperty(mutableTransitiveAuditSummary(body), field);
      const { service } = createAuditService(body);
      await expect(
        service.packageVulnerabilities({
          registry: "NPM",
          packageName: "express",
          includeTransitive: true,
        }),
      ).rejects.toBeInstanceOf(MalformedPackageIntelligenceResponseError);
    },
  );
  it.each([
    "affectedCount",
    "nonAffectingCount",
    "unknownCount",
    "totalCount",
  ] as const)(
    "requires all four package count fields, including %s",
    async (field) => {
      const body = mutableTransitiveAuditBody();
      Reflect.deleteProperty(mutableFirstAuditPackage(body), field);
      const { service } = createAuditService(body);
      await expect(
        service.packageVulnerabilities({
          registry: "NPM",
          packageName: "express",
          includeTransitive: true,
        }),
      ).rejects.toBeInstanceOf(MalformedPackageIntelligenceResponseError);
    },
  );

  it("keeps complete counts and unknown-only rows with future assessment evidence", async () => {
    const body = mutableTransitiveAuditBody();
    const summary = mutableTransitiveAuditSummary(body);
    Object.assign(summary, {
      affected: { totalVulnerabilities: 7 },
      unknown: { totalVulnerabilities: 2 },
      nonAffecting: { totalVulnerabilities: 3 },
      combined: { totalVulnerabilities: 12 },
      futureCounter: 99,
    });
    const pkg = mutableFirstAuditPackage(body);
    Object.assign(pkg, {
      affectedCount: 0,
      nonAffectingCount: 0,
      totalCount: 2,
      unknownCount: 2,
    });
    for (const row of pkg.advisoryOccurrences)
      Object.assign(row, {
        affectsResolvedVersion: false,
        matchedAffectedVersionRanges: [],
        fixVersionsAboveResolved: [],
        nearestFixedVersion: null,
        assessmentStatus: "FUTURE_UNKNOWN",
        assessmentReasons: ["INVALID_RANGE", "FUTURE_REASON"],
        futureEvidence: "ignored",
      });
    const { service, fetchFn } = createAuditService(body);
    const result = await service.packageVulnerabilities({
      registry: "NPM",
      packageName: "express",
      includeTransitive: true,
      advisoryScope: "UNKNOWN",
      includeTransitiveAdvisoryDetails: true,
    });
    expect(result.transitive).toMatchObject({
      advisoryScope: "UNKNOWN",
      affectedCount: 7,
      nonAffectingCount: 3,
      unknownCount: 2,
      totalCount: 12,
      occurrenceCount: 2,
      packageCount: 1,
      packages: [
        {
          affectedCount: 0,
          nonAffectingCount: 0,
          unknownCount: 2,
          totalCount: 2,
          occurrenceCount: 2,
          occurrences: [
            {
              assessmentStatus: "FUTURE_UNKNOWN",
              assessmentReasons: ["INVALID_RANGE", "FUTURE_REASON"],
            },
            {
              assessmentStatus: "FUTURE_UNKNOWN",
              assessmentReasons: ["INVALID_RANGE", "FUTURE_REASON"],
            },
          ],
        },
      ],
    });
    expect(JSON.stringify(result)).not.toContain("futureCounter");
    expect(JSON.stringify(result)).not.toContain("futureEvidence");
    const calls = fetchFn.mock.calls as unknown as Array<[string, RequestInit]>;
    const wire = JSON.parse(String(calls[1]![1].body));
    expect(wire.variables).toMatchObject({
      scope: "UNKNOWN",
      includeTransitiveAdvisoryDetails: true,
    });
    expect(wire.query).toContain("unknown { totalVulnerabilities }");
    expect(wire.query).toContain("unknownCount");
    expect(wire.query.match(/totalVulnerabilities/g)).toHaveLength(4);
    expect(wire.query.match(/\bunknownCount\b/g)).toHaveLength(1);
    expect(wire.query).toContain("assessmentReasons");
  });

  it("retains nonempty reasons for JSON detail on affected occurrences", async () => {
    const body = mutableTransitiveAuditBody();
    for (const row of mutableFirstAuditPackage(body).advisoryOccurrences)
      Object.assign(row, {
        assessmentStatus: "AFFECTED",
        assessmentReasons: ["INVALID_RANGE"],
      });
    const { service, fetchFn } = createAuditService(body);
    const result = await service.packageVulnerabilities({
      registry: "NPM",
      packageName: "express",
      includeTransitive: true,
      includeTransitiveAdvisoryDetails: true,
    });
    expect(
      result.transitive!.packages[0]!.occurrences[0]!.assessmentReasons,
    ).toEqual(["INVALID_RANGE"]);
    const calls = fetchFn.mock.calls as unknown as Array<[string, RequestInit]>;
    const wire = JSON.parse(String(calls[1]![1].body));
    expect(wire.variables.includeTransitiveAdvisoryDetails).toBe(true);
    expect(wire.query).toMatch(
      /assessmentReasons\s+matchedAffectedVersionRanges/,
    );
  });

  it("keeps lazy sources off unbounded transitive rows when direct source details are enabled", async () => {
    const { affected: _, ...source } = structuredClone(defaultAdvisoryDetails);
    const queries: string[] = [];
    const fetchFn = mock((_url: string, init?: RequestInit) => {
      const { query, variables } = JSON.parse(String(init?.body));
      queries.push(query);
      return Promise.resolve(
        jsonResponse(
          query.includes("PackageTransitiveVulnerabilityAudit")
            ? TRANSITIVE_AUDIT_BODY
            : query.includes("vulnerabilityLookup(")
              ? {
                  data: {
                    vulnerabilityLookup: variables.ids.map((osvId: string) => ({
                      advisory: { ...source, osvId },
                      unknownDetails: [],
                    })),
                  },
                }
              : VULNS_HAPPY_BODY,
        ),
      );
    });
    const service = new PackageIntelligenceServiceImpl(
      ENDPOINT,
      createMockTokenProvider(),
      asFetchFn(fetchFn),
    );
    const report = await service.packageVulnerabilities({
      registry: "NPM",
      packageName: "express",
      includeTransitive: true,
      includeSourceDetails: true,
    });
    expect(queries).toHaveLength(3);
    expect(queries[1]).toContain("vulnerabilityLookup(");
    expect(queries[2]).not.toMatch(/sourceDetails|vulnerabilityLookup/);
    expect(report.sourceDetails?.map(({ source }) => source?.osvId)).toEqual(
      report.security?.vulnerabilities?.map(({ osvId }) => osvId),
    );
    expect(report.transitive).toBeDefined();
  });

  it("maps a happy-path response to VulnerabilityReport", async () => {
    const fetchFn = mock(() => Promise.resolve(jsonResponse(VULNS_HAPPY_BODY)));
    const service = new PackageIntelligenceServiceImpl(
      ENDPOINT,
      createMockTokenProvider(),
      asFetchFn(fetchFn),
    );

    const result = await service.packageVulnerabilities({
      registry: "NPM",
      packageName: "express",
    });

    expect(result.package.name).toBe("express");
    expect(result.package.version).toBe("4.18.0");
    expect(result.security?.affectedVulnerabilityCount).toBe(2);
    expect(result.security?.nonAffectingVulnerabilityCount).toBe(3);
    expect(result.security?.allVulnerabilityCount).toBe(5);
    expect(result.security?.upgradePaths).toEqual(["4.18.2"]);
    expect(result.security?.vulnerabilities?.[0]?.osvId).toBe(
      "GHSA-xxxx-xxxx-xxxx",
    );
    expect(result.security?.vulnerabilities?.[1]?.isMalicious).toBe(true);
    expect(result.security?.vulnerabilities?.[0]?.affectsInspectedVersion).toBe(
      true,
    );
    expect(
      result.security?.vulnerabilities?.[0]?.matchedAffectedVersionRanges,
    ).toEqual([">= 4.0.0, < 4.18.2"]);
  });

  it.each([undefined, false] as const)(
    "keeps direct-only query and result unchanged when includeTransitive=%s",
    async (includeTransitive) => {
      let captured: string | undefined;
      const fetchFn = mock((_url: string, init?: RequestInit) => {
        captured = init?.body as string;
        return Promise.resolve(jsonResponse(VULNS_HAPPY_BODY));
      });
      const service = new PackageIntelligenceServiceImpl(
        ENDPOINT,
        createMockTokenProvider(),
        asFetchFn(fetchFn),
      );

      await service.packageVulnerabilities({
        registry: "NPM",
        packageName: "express",
        ...(includeTransitive === undefined ? {} : { includeTransitive }),
      });

      expect(fetchFn).toHaveBeenCalledTimes(1);
      const parsed = JSON.parse(captured ?? "{}");
      expect(parsed.variables).toEqual({
        registry: "NPM",
        name: "express",
        version: undefined,
        minSeverity: undefined,
        includeWithdrawn: undefined,
        scope: undefined,
        after: null,
        relatedAfter: null,
      });
      expect(parsed.query).toContain("packageVulnerabilities(");
      expect(parsed.query).not.toContain("PackageTransitiveVulnerabilityAudit");
    },
  );

  it("sends packageVulnerabilities query with wire variables", async () => {
    let captured: string | undefined;
    const fetchFn = mock((_url: string, init?: RequestInit) => {
      captured = init?.body as string;
      return Promise.resolve(jsonResponse(VULNS_HAPPY_BODY));
    });
    const service = new PackageIntelligenceServiceImpl(
      ENDPOINT,
      createMockTokenProvider(),
      asFetchFn(fetchFn),
    );

    await service.packageVulnerabilities({
      registry: "NPM",
      packageName: "express",
      version: "4.18.0",
      minSeverity: 7.0,
      includeWithdrawn: true,
    });

    expect(captured).toBeDefined();
    const parsed = JSON.parse(captured ?? "{}");
    expect(parsed.query).toContain(
      "packageVulnerabilities(registry: $registry",
    );
    expect(parsed.query).toContain("scope: $scope, relationship: PACKAGE");
    expect(parsed.query).not.toContain("vulnerabilityCount");
    expect(parsed.variables).toEqual({
      registry: "NPM",
      name: "express",
      version: "4.18.0",
      minSeverity: 7.0,
      includeWithdrawn: true,
      scope: undefined,
      after: null,
      relatedAfter: null,
    });
  });

  it("sends requested advisory scope on vulnerability queries", async () => {
    let captured: string | undefined;
    const fetchFn = mock((_url: string, init?: RequestInit) => {
      captured = init?.body as string;
      return Promise.resolve(jsonResponse(VULNS_HAPPY_BODY));
    });
    const service = new PackageIntelligenceServiceImpl(
      ENDPOINT,
      createMockTokenProvider(),
      asFetchFn(fetchFn),
    );

    await service.packageVulnerabilities({
      registry: "NPM",
      packageName: "express",
      advisoryScope: "NON_AFFECTING",
    });

    const parsed = JSON.parse(captured ?? "{}");
    expect(parsed.variables.scope).toBe("NON_AFFECTING");
  });

  it("throws MalformedPackageIntelligenceResponseError when name is null", async () => {
    const body = {
      data: {
        packageVulnerabilities: {
          package: { name: null, registry: "NPM", version: "1.0.0" },
          security: null,
        },
      },
    };
    const fetchFn = mock(() => Promise.resolve(jsonResponse(body)));
    const service = new PackageIntelligenceServiceImpl(
      ENDPOINT,
      createMockTokenProvider(),
      asFetchFn(fetchFn),
    );

    await expect(
      service.packageVulnerabilities({
        registry: "NPM",
        packageName: "x",
      }),
    ).rejects.toBeInstanceOf(MalformedPackageIntelligenceResponseError);
  });

  it("preserves unselected-release history when version is null", async () => {
    const body = {
      data: {
        packageVulnerabilities: {
          package: { name: "express", version: null },
          security: null,
        },
      },
    };
    const fetchFn = mock(() => Promise.resolve(jsonResponse(body)));
    const service = new PackageIntelligenceServiceImpl(
      ENDPOINT,
      createMockTokenProvider(),
      asFetchFn(fetchFn),
    );

    const report = await service.packageVulnerabilities({
      registry: "NPM",
      packageName: "express",
    });
    expect(report.package.version).toBeNull();
  });

  it("handles empty vulnerabilities list (zero-vulns success)", async () => {
    const body = {
      data: {
        packageVulnerabilities: {
          package: { name: "express", registry: "NPM", version: "4.18.2" },
          security: {
            source: null,
            affectedVulnerabilityCount: 0,
            nonAffectingVulnerabilityCount: 2,
            allVulnerabilityCount: 2,
            currentVersionAffected: false,
            upgradePaths: [],
            advisories: {
              entries: [],
              pageInfo: { hasNextPage: false, endCursor: null, totalCount: 0 },
            },
          },
        },
      },
    };
    const fetchFn = mock(() => Promise.resolve(jsonResponse(body)));
    const service = new PackageIntelligenceServiceImpl(
      ENDPOINT,
      createMockTokenProvider(),
      asFetchFn(fetchFn),
    );

    const result = await service.packageVulnerabilities({
      registry: "NPM",
      packageName: "express",
    });

    expect(result.security?.affectedVulnerabilityCount).toBe(0);
    expect(result.security?.nonAffectingVulnerabilityCount).toBe(2);
    expect(result.security?.allVulnerabilityCount).toBe(2);
    expect(result.security?.vulnerabilities).toEqual([]);
  });

  it("fetches all affected advisory pages", async () => {
    const firstPage = structuredClone(VULNS_HAPPY_BODY);
    if (!firstPage.data.packageVulnerabilities.security) {
      throw new Error("fixture missing security block");
    }
    const firstPageInfo = firstPage.data.packageVulnerabilities.security
      .advisories.pageInfo as {
      hasNextPage: boolean;
      endCursor: string | null;
      totalCount: number;
    };
    firstPageInfo.hasNextPage = true;
    firstPageInfo.endCursor = "cursor-1";
    firstPageInfo.totalCount = 3;
    const secondPage = structuredClone(VULNS_HAPPY_BODY);
    if (!secondPage.data.packageVulnerabilities.security) {
      throw new Error("fixture missing security block");
    }
    secondPage.data.packageVulnerabilities.security.advisories.entries = [
      {
        osvId: "GHSA-last-last-last",
        sourcePublisher: "OSV",
        summary: "Last page advisory",
        severityScore: 4.1,
        severityType: "CVSS_V3",
        affectedVersionRanges: [">= 4.0.0, < 4.17.0"],
        affectedVersionRangesCount: 1,
        affectedVersionRangesTruncated: false,
        fixedInVersions: ["4.17.0"],
        publishedAt: "2023-01-01T00:00:00Z",
        modifiedAt: null,
        withdrawnAt: null,
        aliases: [],
        isMalicious: false,
        affectsInspectedVersion: true,
        matchedAffectedVersionRanges: [">= 4.0.0, < 4.17.0"],
        duplicateIds: [],
      },
    ];
    secondPage.data.packageVulnerabilities.security.advisories.pageInfo = {
      hasNextPage: false,
      endCursor: null,
      totalCount: 3,
    };

    const fetchFn = mock((_url: string, init?: RequestInit) => {
      const parsed = JSON.parse((init?.body as string | undefined) ?? "{}");
      if (parsed.variables.after === "cursor-1") {
        return Promise.resolve(jsonResponse(secondPage));
      }
      return Promise.resolve(jsonResponse(firstPage));
    });
    const service = new PackageIntelligenceServiceImpl(
      ENDPOINT,
      createMockTokenProvider(),
      asFetchFn(fetchFn),
    );

    const result = await service.packageVulnerabilities({
      registry: "NPM",
      packageName: "express",
    });

    expect(fetchFn).toHaveBeenCalledTimes(2);
    expect(result.security?.vulnerabilities?.map((vuln) => vuln.osvId)).toEqual(
      ["GHSA-xxxx-xxxx-xxxx", "GHSA-mmmm-mmmm-mmmm", "GHSA-last-last-last"],
    );
  });

  it("runs one minimal transitive audit after direct pagination", async () => {
    const firstPage = structuredClone(VULNS_HAPPY_BODY);
    if (!firstPage.data.packageVulnerabilities.security) {
      throw new Error("fixture missing security block");
    }
    const firstPageInfo = firstPage.data.packageVulnerabilities.security
      .advisories.pageInfo as {
      hasNextPage: boolean;
      endCursor: string | null;
      totalCount: number;
    };
    firstPageInfo.hasNextPage = true;
    firstPageInfo.endCursor = "cursor-1";
    firstPageInfo.totalCount = 3;
    const secondPage = structuredClone(VULNS_HAPPY_BODY);
    if (!secondPage.data.packageVulnerabilities.security) {
      throw new Error("fixture missing security block");
    }
    const firstEntry =
      firstPage.data.packageVulnerabilities.security.advisories.entries[0];
    if (!firstEntry) throw new Error("fixture missing first advisory entry");
    secondPage.data.packageVulnerabilities.security.advisories.entries = [
      { ...firstEntry, osvId: "GHSA-page-two" },
    ];
    secondPage.data.packageVulnerabilities.security.advisories.pageInfo = {
      hasNextPage: false,
      endCursor: null,
      totalCount: 3,
    };

    const requests: Array<{
      query: string;
      variables: Record<string, unknown>;
    }> = [];
    const fetchFn = mock((_url: string, init?: RequestInit) => {
      const body = JSON.parse((init?.body as string | undefined) ?? "{}");
      requests.push(body);
      if (body.query.includes("PackageTransitiveVulnerabilityAudit")) {
        return Promise.resolve(jsonResponse(TRANSITIVE_AUDIT_BODY));
      }
      if (body.variables.after === "cursor-1") {
        return Promise.resolve(jsonResponse(secondPage));
      }
      return Promise.resolve(jsonResponse(firstPage));
    });
    const service = new PackageIntelligenceServiceImpl(
      ENDPOINT,
      createMockTokenProvider(),
      asFetchFn(fetchFn),
    );

    const result = await service.packageVulnerabilities({
      registry: "NPM",
      packageName: "express",
      version: "4.17.0",
      minSeverity: 7.0,
      includeTransitive: true,
    });

    expect(fetchFn).toHaveBeenCalledTimes(3);
    expect(requests[2]?.variables).toEqual({
      registry: "NPM",
      name: "express",
      version: "4.18.0",
      minSeverity: 7.0,
      scope: "AFFECTED",
      includeTransitiveAdvisoryDetails: false,
    });
    expect(requests[2]?.query).toContain("includeTransitive: true");
    expect(requests[2]?.query).toContain(
      "advisoryOccurrences(scope: $scope, minSeverity: $minSeverity)",
    );
    expect(result.transitive).toMatchObject({
      advisoryScope: "AFFECTED",
      totalPackagesAnalyzed: 4,
      packageCount: 1,
      occurrenceCount: 2,
    });
  });

  describe("caller cancellation during follow-up requests", () => {
    function pagedVulnerabilityBodies() {
      const firstPage = structuredClone(VULNS_HAPPY_BODY);
      const security = firstPage.data.packageVulnerabilities.security;
      if (!security) throw new Error("fixture missing security block");
      const pageInfo = security.advisories.pageInfo as {
        hasNextPage: boolean;
        endCursor: string | null;
        totalCount: number;
      };
      pageInfo.hasNextPage = true;
      pageInfo.endCursor = "cursor-1";
      pageInfo.totalCount = 3;
      const secondPage = structuredClone(VULNS_HAPPY_BODY);
      const secondSecurity = secondPage.data.packageVulnerabilities.security;
      const firstEntry = security.advisories.entries[0];
      if (!secondSecurity || !firstEntry) {
        throw new Error("fixture missing advisory entries");
      }
      secondSecurity.advisories.entries = [
        { ...firstEntry, osvId: "GHSA-page-two" },
      ];
      secondSecurity.advisories.pageInfo = {
        hasNextPage: false,
        endCursor: null,
        totalCount: 3,
      };
      return { firstPage, secondPage };
    }

    it("aborts a later advisory page and stops paginating", async () => {
      const controller = new AbortController();
      const reason = new Error("caller cancelled on page two");
      const { firstPage } = pagedVulnerabilityBodies();
      const fetchFn = mock((_url: string, init?: RequestInit) => {
        const body = JSON.parse((init?.body as string | undefined) ?? "{}");
        if (body.variables.after === "cursor-1") {
          return abortDuringRequest(controller, reason, init);
        }
        return Promise.resolve(jsonResponse(firstPage));
      });
      const service = new PackageIntelligenceServiceImpl(
        ENDPOINT,
        createMockTokenProvider(),
        asFetchFn(fetchFn),
      );

      await expect(
        service.packageVulnerabilities(
          { registry: "NPM", packageName: "express", includeTransitive: true },
          { signal: controller.signal },
        ),
      ).rejects.toBe(reason);
      expect(fetchFn).toHaveBeenCalledTimes(2);
      expect(fetchFn.mock.calls[1]?.[1]?.signal?.aborted).toBe(true);
    });

    it("aborts the transitive audit after direct pagination", async () => {
      const controller = new AbortController();
      const reason = new Error("caller cancelled during transitive audit");
      const { firstPage, secondPage } = pagedVulnerabilityBodies();
      const fetchFn = mock((_url: string, init?: RequestInit) => {
        const body = JSON.parse((init?.body as string | undefined) ?? "{}");
        if (body.query.includes("PackageTransitiveVulnerabilityAudit")) {
          return abortDuringRequest(controller, reason, init);
        }
        return Promise.resolve(
          jsonResponse(
            body.variables.after === "cursor-1" ? secondPage : firstPage,
          ),
        );
      });
      const service = new PackageIntelligenceServiceImpl(
        ENDPOINT,
        createMockTokenProvider(),
        asFetchFn(fetchFn),
      );

      await expect(
        service.packageVulnerabilities(
          { registry: "NPM", packageName: "express", includeTransitive: true },
          { signal: controller.signal },
        ),
      ).rejects.toBe(reason);
      expect(fetchFn).toHaveBeenCalledTimes(3);
      expect(fetchFn.mock.calls[2]?.[1]?.signal?.aborted).toBe(true);
    });
  });

  it("sends the canonical registry while accepting lowercase response identities", async () => {
    const directBody = structuredClone(VULNS_HAPPY_BODY);
    directBody.data.packageVulnerabilities.package.registry = "npm";
    const auditBody = structuredClone(TRANSITIVE_AUDIT_BODY);
    auditBody.data.packageDependencies.package.registry = "npm";
    const requests: Array<{
      query: string;
      variables: Record<string, unknown>;
    }> = [];
    const fetchFn = mock((_url: string, init?: RequestInit) => {
      const body = JSON.parse((init?.body as string | undefined) ?? "{}");
      requests.push(body);
      return Promise.resolve(
        jsonResponse(
          body.query.includes("PackageTransitiveVulnerabilityAudit")
            ? auditBody
            : directBody,
        ),
      );
    });
    const service = new PackageIntelligenceServiceImpl(
      ENDPOINT,
      createMockTokenProvider(),
      asFetchFn(fetchFn),
    );

    const result = await service.packageVulnerabilities({
      registry: "NPM",
      packageName: "express",
      version: "4.17.1",
      minSeverity: 7.0,
      includeTransitive: true,
    });

    expect(fetchFn).toHaveBeenCalledTimes(2);
    expect(requests[0]?.variables).toMatchObject({
      registry: "NPM",
      name: "express",
      version: "4.17.1",
      minSeverity: 7.0,
    });
    expect(requests[1]?.variables).toEqual({
      registry: "NPM",
      name: "express",
      version: "4.18.0",
      minSeverity: 7.0,
      scope: "AFFECTED",
      includeTransitiveAdvisoryDetails: false,
    });
    expect(result.package).toMatchObject({
      name: "express",
      registry: "npm",
      version: "4.18.0",
    });
    expect(result.transitive).toMatchObject({
      advisoryScope: "AFFECTED",
      packageCount: 1,
      occurrenceCount: 2,
    });
  });

  it("promotes transitive generic version errors using the resolved latest identity", async () => {
    const requests: Array<{
      query: string;
      variables: Record<string, unknown>;
    }> = [];
    const fetchFn = mock((_url: string, init?: RequestInit) => {
      const body = JSON.parse((init?.body as string | undefined) ?? "{}");
      requests.push(body);
      if (body.query.includes("PackageTransitiveVulnerabilityAudit")) {
        return Promise.resolve(
          jsonResponse({
            errors: [{ message: "No matching version found" }],
          }),
        );
      }
      return Promise.resolve(jsonResponse(VULNS_HAPPY_BODY));
    });
    const service = new PackageIntelligenceServiceImpl(
      ENDPOINT,
      createMockTokenProvider(),
      asFetchFn(fetchFn),
    );

    try {
      await service.packageVulnerabilities({
        registry: "NPM",
        packageName: "express",
        includeTransitive: true,
      });
      throw new Error("expected typed version error");
    } catch (error) {
      expect(error).toBeInstanceOf(PackageIntelligenceVersionNotFoundError);
      const typed = error as PackageIntelligenceVersionNotFoundError;
      expect(typed.packageName).toBe("npm:express");
      expect(typed.requestedVersion).toBe("4.18.0");
    }
    expect(requests[1]?.variables).toEqual({
      registry: "NPM",
      name: "express",
      version: "4.18.0",
      minSeverity: undefined,
      scope: "AFFECTED",
      includeTransitiveAdvisoryDetails: false,
    });
  });

  it("selects only the field-minimal transitive audit contract", async () => {
    const { service, fetchFn } = createAuditService(TRANSITIVE_AUDIT_BODY);

    await service.packageVulnerabilities({
      registry: "NPM",
      packageName: "express",
      minSeverity: 4.0,
      includeTransitive: true,
    });

    const captured = JSON.parse(
      ((fetchFn.mock.calls as unknown as Array<[string, RequestInit]>)[1]?.[1]
        ?.body as string) ?? "{}",
    );
    const query = captured.query as string;
    expect(query).toContain("name");
    expect(query).toContain("registry");
    expect(query).toContain("version");
    expect(query).toContain("totalVulnerabilities");
    expect(query).toContain("totalPackagesAnalyzed");
    expect(query).toContain("affected { totalVulnerabilities }");
    expect(query).toContain("affectedCount");
    expect(query).toContain("matchedAffectedVersionRanges");
    expect(query).toContain("fixVersionsAboveResolved");
    expect(query).toContain("nearestFixedVersion");
    expect(query).toContain(
      "affectedVersionRanges @include(if: $includeTransitiveAdvisoryDetails)",
    );
    expect(query).toContain(
      "fixedInVersions @include(if: $includeTransitiveAdvisoryDetails)",
    );
    expect(query).toMatch(/package \{\s*name\s+registry\s+version/s);
    expect(query).toMatch(/packages \{\s*registry\s+name\s+affectedCount/s);
    expect(query).not.toContain("limit");
    for (const forbidden of [
      "versions",
      "advisoryIds",
      "mostCritical",
      "direct",
      "dependencyGraph",
      "dependencyGroups",
      "dependencyIssues",
      "conflicts",
      "circularDependencyCycles",
    ]) {
      if (forbidden === "affectedVersionRanges") {
        expect(query).not.toMatch(/\baffectedVersionRanges\b/);
      } else {
        expect(query).not.toContain(forbidden);
      }
    }
    const advisoryFields =
      query.match(/^ {14}advisory \{\n([\s\S]*?)^ {14}\}/m)?.[1] ?? "";
    expect(advisoryFields).not.toBe("");
    for (const forbidden of [
      "registry",
      "packageName",
      "severityType",
      "withdrawnAt",
    ]) {
      expect(advisoryFields).not.toMatch(
        new RegExp(`^ {16}${forbidden}$`, "m"),
      );
    }
    expect(captured.variables).toEqual({
      registry: "NPM",
      name: "express",
      version: "4.18.0",
      minSeverity: 4.0,
      scope: "AFFECTED",
      includeTransitiveAdvisoryDetails: false,
    });
  });

  it.each([undefined, false] as const)(
    "transitive advisory-wide details default to false and omit unavailable fields (%s)",
    async (includeTransitiveAdvisoryDetails) => {
      const body = mutableTransitiveAuditBody();
      const firstOccurrence = mutableFirstAuditOccurrence(body);
      const advisoryPublications = [
        {
          advisoryId: firstOccurrence.advisory.osvId,
          originalId: firstOccurrence.advisory.osvId,
          sourcePublisher: "OSV",
          url: "https://example.com/advisories/dependency",
        },
      ];
      firstOccurrence.advisory.advisoryPublications = advisoryPublications;
      firstOccurrence.advisory.affectedVersionRanges = null;
      firstOccurrence.advisory.fixedInVersions = null;
      const secondOccurrence =
        mutableFirstAuditPackage(body).advisoryOccurrences[1];
      if (!secondOccurrence)
        throw new Error("fixture missing second occurrence");
      secondOccurrence.advisory.affectedVersionRanges = [];
      secondOccurrence.advisory.fixedInVersions = [];
      const { service, fetchFn } = createAuditService(body);

      const result = await service.packageVulnerabilities({
        registry: "NPM",
        packageName: "express",
        includeTransitive: true,
        ...(includeTransitiveAdvisoryDetails === undefined
          ? {}
          : { includeTransitiveAdvisoryDetails }),
      });

      const captured = JSON.parse(
        ((fetchFn.mock.calls as unknown as Array<[string, RequestInit]>)[1]?.[1]
          ?.body as string) ?? "{}",
      );
      const query = captured.query as string;
      expect(query).toContain(
        "advisoryPublications { advisoryId originalId sourcePublisher url }",
      );
      expect(query).not.toContain("sourceDetails");
      expect(captured.variables.includeTransitiveAdvisoryDetails).toBe(false);
      expect(query).toMatch(
        /\$includeTransitiveAdvisoryDetails: Boolean! = false/,
      );
      expect(query).toMatch(
        /affectedVersionRanges\s+@include\(if: \$includeTransitiveAdvisoryDetails\)/,
      );
      expect(query).toMatch(
        /fixedInVersions\s+@include\(if: \$includeTransitiveAdvisoryDetails\)/,
      );
      for (const occurrence of result.transitive?.packages[0]?.occurrences ??
        []) {
        expect(occurrence.advisory.affectedVersionRanges).toBeUndefined();
        expect(occurrence.advisory.fixedInVersions).toBeUndefined();
      }
      expect(
        result.transitive?.packages[0]?.occurrences[0]?.advisory
          .advisoryPublications,
      ).toEqual(advisoryPublications);
    },
  );

  it("transitive advisory-wide details preserve populated ranges and fixes when requested", async () => {
    const body = mutableTransitiveAuditBody();
    const firstOccurrence = mutableFirstAuditOccurrence(body);
    firstOccurrence.advisory.affectedVersionRanges = [">= 0.0.0, < 0.7.1"];
    firstOccurrence.advisory.fixedInVersions = ["0.7.1"];
    const secondOccurrence =
      mutableFirstAuditPackage(body).advisoryOccurrences[1];
    if (!secondOccurrence) throw new Error("fixture missing second occurrence");
    secondOccurrence.advisory.affectedVersionRanges = [">= 0.0.0, < 0.7.2"];
    secondOccurrence.advisory.fixedInVersions = ["0.7.2"];
    const { service, fetchFn } = createAuditService(body);

    const result = await service.packageVulnerabilities({
      registry: "NPM",
      packageName: "express",
      includeTransitive: true,
      includeTransitiveAdvisoryDetails: true,
    });

    const captured = JSON.parse(
      ((fetchFn.mock.calls as unknown as Array<[string, RequestInit]>)[1]?.[1]
        ?.body as string) ?? "{}",
    );
    expect(captured.variables.includeTransitiveAdvisoryDetails).toBe(true);
    expect(result.transitive?.packages[0]?.occurrences).toMatchObject([
      {
        matchedAffectedVersionRanges: [">= 0.0.0, < 0.7.1"],
        fixVersionsAboveResolved: ["0.7.1"],
        nearestFixedVersion: "0.7.1",
        advisory: {
          affectedVersionRanges: [">= 0.0.0, < 0.7.1"],
          fixedInVersions: ["0.7.1"],
        },
      },
      {
        matchedAffectedVersionRanges: [">= 0.0.0, < 0.7.2"],
        fixVersionsAboveResolved: ["0.7.2"],
        nearestFixedVersion: "0.7.2",
        advisory: {
          affectedVersionRanges: [">= 0.0.0, < 0.7.2"],
          fixedInVersions: ["0.7.2"],
        },
      },
    ]);
  });

  it("applies ALL scope to transitive counts and occurrence rows", async () => {
    const body = mutableTransitiveAuditBody();
    const summary = mutableTransitiveAuditSummary(body);
    const secondOccurrence = summary.packages[0]?.advisoryOccurrences[1];
    if (!secondOccurrence) throw new Error("fixture missing second occurrence");
    secondOccurrence.affectsResolvedVersion = false;
    secondOccurrence.matchedAffectedVersionRanges = [];
    secondOccurrence.fixVersionsAboveResolved = [];
    secondOccurrence.nearestFixedVersion = null;
    summary.affected.totalVulnerabilities = 1;
    summary.nonAffecting.totalVulnerabilities = 1;
    Object.assign(mutableFirstAuditPackage(body), {
      affectedCount: 1,
      nonAffectingCount: 1,
    });
    const { service, fetchFn } = createAuditService(body);

    const result = await service.packageVulnerabilities({
      registry: "NPM",
      packageName: "express",
      includeTransitive: true,
      advisoryScope: "ALL",
    });

    const captured = JSON.parse(
      ((fetchFn.mock.calls as unknown as Array<[string, RequestInit]>)[1]?.[1]
        ?.body as string) ?? "{}",
    );
    expect(captured.query).toContain("combined { totalVulnerabilities }");
    expect(captured.query).toContain("totalCount");
    expect(captured.variables.scope).toBe("ALL");
    expect(result.transitive).toMatchObject({
      advisoryScope: "ALL",
      packageCount: 1,
      occurrenceCount: 2,
    });
    expect(
      result.transitive?.packages[0]?.occurrences.map(
        (occurrence) => occurrence.affectsResolvedVersion,
      ),
    ).toEqual([true, false]);
  });

  it("selects only historical transitive counts and rows for NON_AFFECTING", async () => {
    const body = mutableTransitiveAuditBody();
    const summary = mutableTransitiveAuditSummary(body);
    for (const occurrence of summary.packages[0]?.advisoryOccurrences ?? []) {
      occurrence.affectsResolvedVersion = false;
      occurrence.matchedAffectedVersionRanges = [];
      occurrence.fixVersionsAboveResolved = [];
      occurrence.nearestFixedVersion = null;
    }
    summary.affected.totalVulnerabilities = 0;
    summary.nonAffecting.totalVulnerabilities = 2;
    Object.assign(mutableFirstAuditPackage(body), {
      affectedCount: 0,
      nonAffectingCount: 2,
    });
    const { service, fetchFn } = createAuditService(body);

    const result = await service.packageVulnerabilities({
      registry: "NPM",
      packageName: "express",
      includeTransitive: true,
      advisoryScope: "NON_AFFECTING",
    });

    const captured = JSON.parse(
      ((fetchFn.mock.calls as unknown as Array<[string, RequestInit]>)[1]?.[1]
        ?.body as string) ?? "{}",
    );
    expect(captured.query).toContain("nonAffecting { totalVulnerabilities }");
    expect(captured.query).toContain("nonAffectingCount");
    expect(captured.variables.scope).toBe("NON_AFFECTING");
    expect(result.transitive?.advisoryScope).toBe("NON_AFFECTING");
    expect(
      result.transitive?.packages[0]?.occurrences.every(
        (occurrence) => occurrence.affectsResolvedVersion === false,
      ),
    ).toBe(true);
  });

  it("normalizes positive affected packages and preserves occurrence evidence", async () => {
    const { service } = createAuditService(TRANSITIVE_AUDIT_BODY);

    const result = await service.packageVulnerabilities({
      registry: "NPM",
      packageName: "express",
      includeTransitive: true,
    });

    expect(result.transitive).toMatchObject({
      advisoryScope: "AFFECTED",
      totalPackagesAnalyzed: 4,
      packageCount: 1,
      occurrenceCount: 2,
      calculatedAt: "2025-01-01T00:00:00Z",
    });
    const packageResult = result.transitive?.packages[0];
    expect(packageResult).toMatchObject({
      registry: "NPM",
      name: "cookie",
      occurrenceCount: 2,
    });
    expect(packageResult?.occurrences).toHaveLength(2);
    expect(packageResult?.occurrences[0]).toMatchObject({
      version: "0.7.0",
      affectsResolvedVersion: true,
      matchedAffectedVersionRanges: [">= 0.0.0, < 0.7.1"],
      fixVersionsAboveResolved: ["0.7.1"],
      nearestFixedVersion: "0.7.1",
      advisory: {
        osvId: "GHSA-cookie-1111-1111",
        aliases: ["CVE-2024-1111"],
      },
    });
  });

  it("normalizes a checked clean transitive audit with an empty package list", async () => {
    const cleanBody = mutableTransitiveAuditBody();
    const summary = mutableTransitiveAuditSummary(cleanBody);
    summary.affected.totalVulnerabilities = 0;
    summary.combined.totalVulnerabilities = 0;
    summary.packages = [];
    summary.totalPackagesAnalyzed = 0;
    const { service } = createAuditService(cleanBody);

    const result = await service.packageVulnerabilities({
      registry: "NPM",
      packageName: "express",
      includeTransitive: true,
    });

    expect(result.transitive).toEqual({
      advisoryScope: "AFFECTED",
      affectedCount: 0,
      nonAffectingCount: 0,
      unknownCount: 0,
      totalCount: 0,
      totalPackagesAnalyzed: 0,
      packageCount: 0,
      occurrenceCount: 0,
      calculatedAt: "2025-01-01T00:00:00Z",
      packages: [],
    });
  });

  it("fails closed when the transitive summary is absent", async () => {
    const body = mutableTransitiveAuditBody();
    delete body.data.packageDependencies.dependencies.transitive
      .vulnerabilitySummary;
    await expectMalformedAudit(body);
  });

  it.each(["totalVulnerabilities", "totalPackagesAnalyzed"] as const)(
    "fails closed when transitive %s is negative",
    async (field) => {
      const body = mutableTransitiveAuditBody();
      const summary = mutableTransitiveAuditSummary(body);
      if (field === "totalVulnerabilities") {
        summary.affected.totalVulnerabilities = -1;
      } else {
        summary.totalPackagesAnalyzed = -1;
      }
      await expectMalformedAudit(body);
    },
  );

  it("fails closed when a negative package count would be filtered away", async () => {
    const body = mutableTransitiveAuditBody();
    const summary = mutableTransitiveAuditSummary(body);
    const firstPackage = summary.packages[0];
    if (!firstPackage) throw new Error("fixture missing transitive package");
    summary.affected.totalVulnerabilities = 0;
    firstPackage.affectedCount = -1;
    firstPackage.advisoryOccurrences = [];
    await expectMalformedAudit(body);
  });

  it.each(["name", "registry", "version"] as const)(
    "fails closed when the transitive root %s differs",
    async (field) => {
      const body = mutableTransitiveAuditBody();
      body.data.packageDependencies.package[field] =
        field === "version" ? "9.9.9" : `different-${field}`;
      await expectMalformedAudit(body);
    },
  );

  it("fails closed when an occurrence lacks resolved-version affectedness", async () => {
    const body = mutableTransitiveAuditBody();
    mutableFirstAuditOccurrence(body).affectsResolvedVersion = false;
    await expectMalformedAudit(body);
  });

  it("fails closed when an occurrence has no matched affected range", async () => {
    const body = mutableTransitiveAuditBody();
    mutableFirstAuditOccurrence(body).matchedAffectedVersionRanges = [];
    await expectMalformedAudit(body);
  });

  it("fails closed when selected transitive affected ranges are not an array", async () => {
    const body = mutableTransitiveAuditBody();
    mutableFirstAuditOccurrence(body).advisory.affectedVersionRanges =
      "not-an-array" as unknown as string[];
    await expectMalformedAudit(body, true);
  });

  it("fails closed when selected transitive fixed versions contain a non-string", async () => {
    const body = mutableTransitiveAuditBody();
    mutableFirstAuditOccurrence(body).advisory.fixedInVersions = [
      "0.7.1",
      42,
    ] as unknown as string[];
    await expectMalformedAudit(body, true);
  });

  it.each([
    "higher fixes without nearest fix",
    "nearest fix without higher fixes",
    "nearest fix absent from higher fixes",
  ])("fails closed when fix metadata is inconsistent: %s", async (shape) => {
    const body = mutableTransitiveAuditBody();
    const occurrence = mutableFirstAuditOccurrence(body);
    if (shape === "higher fixes without nearest fix") {
      occurrence.nearestFixedVersion = null;
    } else if (shape === "nearest fix without higher fixes") {
      occurrence.fixVersionsAboveResolved = [];
    } else {
      occurrence.nearestFixedVersion = "0.7.9";
    }
    await expectMalformedAudit(body);
  });

  it("preserves an occurrence with no higher fix metadata", async () => {
    const body = mutableTransitiveAuditBody();
    const occurrence = mutableFirstAuditOccurrence(body);
    occurrence.fixVersionsAboveResolved = [];
    occurrence.nearestFixedVersion = null;
    const { service } = createAuditService(body);

    const result = await service.packageVulnerabilities({
      registry: "NPM",
      packageName: "express",
      includeTransitive: true,
    });

    expect(result.transitive?.packages[0]?.occurrences[0]).toMatchObject({
      fixVersionsAboveResolved: [],
    });
    expect(
      result.transitive?.packages[0]?.occurrences[0]?.nearestFixedVersion,
    ).toBeUndefined();
  });

  it("fails closed when a package occurrence count differs from its scoped count", async () => {
    const body = mutableTransitiveAuditBody();
    mutableFirstAuditPackage(body).affectedCount = 1;
    await expectMalformedAudit(body);
  });

  it("fails closed when occurrence sum differs from selected total", async () => {
    const body = mutableTransitiveAuditBody();
    const summary = mutableTransitiveAuditSummary(body);
    summary.affected.totalVulnerabilities = 1;
    await expectMalformedAudit(body);
  });

  it("rejects incomplete advisory pagination", async () => {
    const body = structuredClone(VULNS_HAPPY_BODY);
    if (!body.data.packageVulnerabilities.security) {
      throw new Error("fixture missing security block");
    }
    body.data.packageVulnerabilities.security.advisories.pageInfo = {
      hasNextPage: false,
      endCursor: null,
      totalCount: 3,
    };
    const fetchFn = mock(() => Promise.resolve(jsonResponse(body)));
    const service = new PackageIntelligenceServiceImpl(
      ENDPOINT,
      createMockTokenProvider(),
      asFetchFn(fetchFn),
    );

    await expect(
      service.packageVulnerabilities({
        registry: "NPM",
        packageName: "express",
      }),
    ).rejects.toBeInstanceOf(MalformedPackageIntelligenceResponseError);
  });

  it("rejects repeated advisory pagination cursors", async () => {
    const body = structuredClone(VULNS_HAPPY_BODY);
    if (!body.data.packageVulnerabilities.security) {
      throw new Error("fixture missing security block");
    }
    const pageInfo = body.data.packageVulnerabilities.security.advisories
      .pageInfo as {
      hasNextPage: boolean;
      endCursor: string | null;
      totalCount: number;
    };
    pageInfo.hasNextPage = true;
    pageInfo.endCursor = "cursor-1";
    pageInfo.totalCount = 3;
    const fetchFn = mock(() => Promise.resolve(jsonResponse(body)));
    const service = new PackageIntelligenceServiceImpl(
      ENDPOINT,
      createMockTokenProvider(),
      asFetchFn(fetchFn),
    );

    await expect(
      service.packageVulnerabilities({
        registry: "NPM",
        packageName: "express",
      }),
    ).rejects.toBeInstanceOf(MalformedPackageIntelligenceResponseError);
  });

  it("classifies GraphQL VERSION_NOT_FOUND as typed error with structured details", async () => {
    const fetchFn = mock(() =>
      Promise.resolve(
        jsonResponse({
          errors: [
            {
              message: "version not found",
              extensions: {
                code: "VERSION_NOT_FOUND",
                package: "npm:express",
                requested_version: "99.0.0",
                available_package_versions: ["4.18.2", "4.18.1"],
              },
            },
          ],
        }),
      ),
    );
    const service = new PackageIntelligenceServiceImpl(
      ENDPOINT,
      createMockTokenProvider(),
      asFetchFn(fetchFn),
    );

    try {
      await service.packageVulnerabilities({
        registry: "NPM",
        packageName: "express",
        version: "99.0.0",
      });
      throw new Error("expected typed version error");
    } catch (error) {
      expect(error).toBeInstanceOf(PackageIntelligenceVersionNotFoundError);
      const typed = error as PackageIntelligenceVersionNotFoundError;
      expect(typed.packageName).toBe("npm:express");
      expect(typed.requestedVersion).toBe("99.0.0");
      expect(typed.availableVersions).toEqual(["4.18.2", "4.18.1"]);
    }
  });

  it("classifies GraphQL VERSION_NOT_FOUND with empty extensions (backend not wired)", async () => {
    const fetchFn = mock(() =>
      Promise.resolve(
        jsonResponse({
          errors: [
            {
              message: "version not found",
              extensions: { code: "VERSION_NOT_FOUND" },
            },
          ],
        }),
      ),
    );
    const service = new PackageIntelligenceServiceImpl(
      ENDPOINT,
      createMockTokenProvider(),
      asFetchFn(fetchFn),
    );

    try {
      await service.packageVulnerabilities({
        registry: "NPM",
        packageName: "express",
        version: "99.0.0",
      });
      throw new Error("expected typed version error");
    } catch (error) {
      expect(error).toBeInstanceOf(PackageIntelligenceVersionNotFoundError);
      const typed = error as PackageIntelligenceVersionNotFoundError;
      expect(typed.packageName).toBeUndefined();
      expect(typed.requestedVersion).toBeUndefined();
      expect(typed.availableVersions).toBeUndefined();
    }
  });

  it("promotes generic 'no matching version' backend error to VersionNotFoundError when a version was requested", async () => {
    // Live backend currently returns the plain message without the
    // typed extensions.code. We recover the `package` and
    // `requestedVersion` fields from the caller's params so the CLI /
    // MCP surfaces can render actionable output.
    const fetchFn = mock(() =>
      Promise.resolve(
        jsonResponse({
          errors: [{ message: "No matching version found" }],
        }),
      ),
    );
    const service = new PackageIntelligenceServiceImpl(
      ENDPOINT,
      createMockTokenProvider(),
      asFetchFn(fetchFn),
    );

    try {
      await service.packageVulnerabilities({
        registry: "NPM",
        packageName: "lodash",
        version: "99.99.99",
      });
      throw new Error("expected typed version error");
    } catch (error) {
      expect(error).toBeInstanceOf(PackageIntelligenceVersionNotFoundError);
      const typed = error as PackageIntelligenceVersionNotFoundError;
      // Qualified with lowercase registry prefix to match the typed
      // (backend-sent) VERSION_NOT_FOUND shape — keeps CLI / MCP
      // output consistent across the two code paths.
      expect(typed.packageName).toBe("npm:lodash");
      expect(typed.requestedVersion).toBe("99.99.99");
      expect(typed.availableVersions).toBeUndefined();
    }
  });

  it("does NOT promote to VersionNotFoundError when no version was requested (caller asked for latest)", async () => {
    const fetchFn = mock(() =>
      Promise.resolve(
        jsonResponse({
          errors: [{ message: "No matching version found" }],
        }),
      ),
    );
    const service = new PackageIntelligenceServiceImpl(
      ENDPOINT,
      createMockTokenProvider(),
      asFetchFn(fetchFn),
    );

    try {
      await service.packageVulnerabilities({
        registry: "NPM",
        packageName: "lodash",
      });
      throw new Error("expected backend error");
    } catch (error) {
      expect(error).not.toBeInstanceOf(PackageIntelligenceVersionNotFoundError);
    }
  });

  it("does NOT promote when backend supplies an explicit graphqlCode (INTERNAL_ERROR)", async () => {
    // Real backend faults that happen to mention "no matching
    // version" in a joined error string must not have their typed
    // code / retryability silently flipped. Only messages with no
    // graphqlCode at all (current production behaviour on
    // packageVulnerabilities) are eligible for promotion.
    const fetchFn = mock(() =>
      Promise.resolve(
        jsonResponse({
          errors: [
            {
              message: "internal error, no matching version table",
              extensions: { code: "INTERNAL_ERROR" },
            },
          ],
        }),
      ),
    );
    const service = new PackageIntelligenceServiceImpl(
      ENDPOINT,
      createMockTokenProvider(),
      asFetchFn(fetchFn),
    );

    try {
      await service.packageVulnerabilities({
        registry: "NPM",
        packageName: "lodash",
        version: "99.99.99",
      });
      throw new Error("expected backend error");
    } catch (error) {
      expect(error).not.toBeInstanceOf(PackageIntelligenceVersionNotFoundError);
      expect(error).toBeInstanceOf(PackageIntelligenceBackendError);
    }
  });

  describe("a token refused during a multi-page report", () => {
    const refusals = {
      "HTTP 401": () => jsonResponse({ detail: "unauthorized" }, 401),
      "GraphQL UNAUTHORIZED": () =>
        jsonResponse({
          errors: [
            { message: "unauthorized", extensions: { code: "UNAUTHORIZED" } },
          ],
        }),
      // The reader tolerates the first error and must not hide the second.
      "GraphQL UNAUTHORIZED after a failed analysis read": () => {
        const body = structuredClone(VULNS_HAPPY_BODY);
        const { advisories } = body.data.packageVulnerabilities.security;
        Object.assign(advisories.entries[0]!, { analysis: null });
        return jsonResponse({
          ...body,
          errors: [
            {
              message: "analysis unavailable",
              path: [
                "packageVulnerabilities",
                "security",
                "advisories",
                "entries",
                0,
                "analysis",
              ],
              extensions: { code: "UPSTREAM_ERROR", retryable: true },
            },
            {
              message: "unauthorized",
              path: null,
              extensions: { code: "UNAUTHORIZED" },
            },
          ],
        });
      },
    };
    /**
     * Four advisory pages, then the dependency audit. `refuse` holds the
     * zero-based positions of refused requests, retries included.
     */
    function pagedReport(
      refuse: number[],
      refusal: () => Response,
      refresh?: () => Promise<string | undefined>,
    ) {
      const [row] =
        VULNS_HAPPY_BODY.data.packageVulnerabilities.security.advisories
          .entries;
      const sent: string[] = [];
      let issued = 0;
      let current = "token-0";
      const fetchFn = mock((_url: string, init?: RequestInit) => {
        const { query, variables } = JSON.parse(String(init?.body));
        const audit = query.includes("packageDependencies");
        const page = audit
          ? "audit"
          : `page-${Number(variables.after?.slice(5) ?? 0)}`;
        const token = new Headers(init?.headers).get("Authorization");
        sent.push(`${page} ${token?.replace("Bearer ", "")}`);
        if (refuse.includes(sent.length - 1)) return Promise.resolve(refusal());
        if (audit) return Promise.resolve(jsonResponse(TRANSITIVE_AUDIT_BODY));
        const index = Number(page.slice(5));
        const body = structuredClone(VULNS_HAPPY_BODY);
        Object.assign(body.data.packageVulnerabilities.security.advisories, {
          entries: [{ ...row, osvId: `GHSA-${index}` }],
          pageInfo: {
            hasNextPage: index < 3,
            endCursor: index < 3 ? `page-${index + 1}` : null,
            totalCount: 4,
          },
        });
        return Promise.resolve(jsonResponse(body));
      });
      const forceRefresh = mock(
        refresh ??
          (async () => {
            current = `token-${++issued}`;
            return current;
          }),
      );
      const service = new PackageIntelligenceServiceImpl(
        ENDPOINT,
        createMockTokenProvider({
          getToken: mock(async () => current),
          forceRefresh,
        }),
        asFetchFn(fetchFn),
      );
      const run = (signal?: AbortSignal) =>
        service.packageVulnerabilities(
          {
            registry: "NPM",
            packageName: "express",
            version: "4.18.0",
            includeTransitive: true,
          },
          { signal },
        );
      return { run, sent, forceRefresh };
    }

    it.each(Object.entries(refusals))(
      "repeats only the page refused with %s and keeps the renewed token",
      async (_, refusal) => {
        const { run, sent, forceRefresh } = pagedReport([2], refusal);
        const report = await run();
        expect(sent).toEqual([
          "page-0 token-0",
          "page-1 token-0",
          "page-2 token-0",
          "page-2 token-1",
          "page-3 token-1",
          "audit token-1",
        ]);
        expect(forceRefresh).toHaveBeenCalledTimes(1);
        expect(report.security?.vulnerabilities?.map((v) => v.osvId)).toEqual([
          "GHSA-0",
          "GHSA-1",
          "GHSA-2",
          "GHSA-3",
        ]);
        expect(report.transitive).toBeDefined();
      },
    );

    it.each(Object.entries(refusals))(
      "recovers from a second refusal with %s later in the report",
      async (_, refusal) => {
        const { run, sent, forceRefresh } = pagedReport([1, 5], refusal);
        await run();
        expect(sent).toEqual([
          "page-0 token-0",
          "page-1 token-0",
          "page-1 token-1",
          "page-2 token-1",
          "page-3 token-1",
          "audit token-1",
          "audit token-2",
        ]);
        expect(forceRefresh).toHaveBeenCalledTimes(2);
      },
    );

    it.each(Object.entries(refusals))(
      "stops when the renewed token is also refused with %s",
      async (_, refusal) => {
        const { run, sent, forceRefresh } = pagedReport([2, 3], refusal);
        await expect(run()).rejects.toBeInstanceOf(AuthenticationError);
        expect(sent.slice(2)).toEqual(["page-2 token-0", "page-2 token-1"]);
        expect(forceRefresh).toHaveBeenCalledTimes(1);
      },
    );

    it("does not repeat a refused page when the token cannot be renewed", async () => {
      const { run, sent } = pagedReport(
        [2],
        refusals["HTTP 401"],
        async () => undefined,
      );
      await expect(run()).rejects.toBeInstanceOf(AuthenticationError);
      expect(sent).toHaveLength(3);
    });

    it("does not repeat a refused page after the caller cancels", async () => {
      const controller = new AbortController();
      const reason = new Error("cancelled");
      const { run, sent } = pagedReport([2], refusals["HTTP 401"], async () => {
        controller.abort(reason);
        return "token-1";
      });
      await expect(run(controller.signal)).rejects.toBe(reason);
      expect(sent).toHaveLength(3);
    });
  });

  it("classifies GraphQL UNAUTHORIZED (after 2xx) and triggers token refresh", async () => {
    let callCount = 0;
    const fetchFn = mock(() => {
      callCount++;
      if (callCount === 1) {
        return Promise.resolve(
          jsonResponse({
            errors: [
              { message: "unauthorized", extensions: { code: "UNAUTHORIZED" } },
            ],
          }),
        );
      }
      return Promise.resolve(jsonResponse(VULNS_HAPPY_BODY));
    });
    const refreshed = mock(() => Promise.resolve("new-token"));
    const tokenProvider = createMockTokenProvider({
      getToken: mock(() => Promise.resolve("old-token")),
      forceRefresh: refreshed,
    });

    const service = new PackageIntelligenceServiceImpl(
      ENDPOINT,
      tokenProvider,
      asFetchFn(fetchFn),
    );

    const result = await service.packageVulnerabilities({
      registry: "NPM",
      packageName: "express",
    });

    expect(refreshed).toHaveBeenCalledTimes(1);
    expect(result.package.name).toBe("express");
  });

  it("classifies 403 as PackageIntelligenceAccessError", async () => {
    const fetchFn = mock(() =>
      Promise.resolve(jsonResponse({ detail: "no access" }, 403)),
    );
    const service = new PackageIntelligenceServiceImpl(
      ENDPOINT,
      createMockTokenProvider(),
      asFetchFn(fetchFn),
    );

    await expect(
      service.packageVulnerabilities({ registry: "NPM", packageName: "x" }),
    ).rejects.toBeInstanceOf(PackageIntelligenceAccessError);
  });

  it("classifies FEATURE_FLAG_REQUIRED correctly", async () => {
    const fetchFn = mock(() =>
      Promise.resolve(
        jsonResponse({
          errors: [
            {
              message: "flag missing",
              extensions: { code: "FEATURE_FLAG_REQUIRED" },
            },
          ],
        }),
      ),
    );
    const service = new PackageIntelligenceServiceImpl(
      ENDPOINT,
      createMockTokenProvider(),
      asFetchFn(fetchFn),
    );

    await expect(
      service.packageVulnerabilities({ registry: "NPM", packageName: "x" }),
    ).rejects.toBeInstanceOf(PackageIntelligenceFeatureFlagRequiredError);
  });

  it("classifies GraphQL NOT_FOUND as PackageIntelligenceTargetNotFoundError", async () => {
    const fetchFn = mock(() =>
      Promise.resolve(
        jsonResponse({
          errors: [
            { message: "package not found", extensions: { code: "NOT_FOUND" } },
          ],
        }),
      ),
    );
    const service = new PackageIntelligenceServiceImpl(
      ENDPOINT,
      createMockTokenProvider(),
      asFetchFn(fetchFn),
    );

    await expect(
      service.packageVulnerabilities({ registry: "NPM", packageName: "ghost" }),
    ).rejects.toBeInstanceOf(PackageIntelligenceTargetNotFoundError);
  });

  it("classifies VALIDATION_ERROR as PackageIntelligenceValidationError", async () => {
    const fetchFn = mock(() =>
      Promise.resolve(
        jsonResponse({
          errors: [
            {
              message: "bad input",
              extensions: { code: "VALIDATION_ERROR" },
            },
          ],
        }),
      ),
    );
    const service = new PackageIntelligenceServiceImpl(
      ENDPOINT,
      createMockTokenProvider(),
      asFetchFn(fetchFn),
    );

    await expect(
      service.packageVulnerabilities({ registry: "NPM", packageName: "x" }),
    ).rejects.toBeInstanceOf(PackageIntelligenceValidationError);
  });

  it("classifies 5xx as PackageIntelligenceBackendError", async () => {
    const fetchFn = mock(() =>
      Promise.resolve(
        new Response("Server went away", {
          status: 503,
          headers: { "Content-Type": "text/plain" },
        }),
      ),
    );
    const service = new PackageIntelligenceServiceImpl(
      ENDPOINT,
      createMockTokenProvider(),
      asFetchFn(fetchFn),
    );

    try {
      await service.packageVulnerabilities({
        registry: "NPM",
        packageName: "x",
      });
      throw new Error("expected backend error");
    } catch (error) {
      expect(error).toBeInstanceOf(PackageIntelligenceBackendError);
    }
  });

  it("wraps fetch rejection as PackageIntelligenceNetworkError preserving cause", async () => {
    const cause = new Error("ENOTFOUND");
    const fetchFn = mock(() => Promise.reject(cause));
    const service = new PackageIntelligenceServiceImpl(
      ENDPOINT,
      createMockTokenProvider(),
      asFetchFn(fetchFn),
    );

    try {
      await service.packageVulnerabilities({
        registry: "NPM",
        packageName: "x",
      });
      throw new Error("expected network error");
    } catch (error) {
      expect(error).toBeInstanceOf(PackageIntelligenceNetworkError);
      expect((error as PackageIntelligenceNetworkError).cause).toBeDefined();
    }
  });

  it("preserves malicious and withdrawn flags round-trip", async () => {
    const body = {
      data: {
        packageVulnerabilities: {
          package: { name: "shady", registry: "NPM", version: "1.0.0" },
          security: {
            source: null,
            affectedVulnerabilityCount: 2,
            nonAffectingVulnerabilityCount: 0,
            allVulnerabilityCount: 2,
            currentVersionAffected: true,
            upgradePaths: [],
            advisories: {
              entries: [
                {
                  osvId: "GHSA-mal",
                  summary: "Malicious",
                  severityScore: null,
                  severityType: null,
                  affectedVersionRanges: [">= 1.0.0"],
                  affectedVersionRangesCount: 1,
                  affectedVersionRangesTruncated: false,
                  fixedInVersions: [],
                  publishedAt: "2024-01-01T00:00:00Z",
                  modifiedAt: null,
                  withdrawnAt: null,
                  aliases: [],
                  isMalicious: true,
                  affectsInspectedVersion: true,
                  matchedAffectedVersionRanges: [">= 1.0.0"],
                  duplicateIds: [],
                },
                {
                  osvId: "GHSA-wit",
                  summary: "Retracted advisory",
                  severityScore: 6.5,
                  severityType: null,
                  affectedVersionRanges: [">= 1.0.0"],
                  affectedVersionRangesCount: 1,
                  affectedVersionRangesTruncated: false,
                  fixedInVersions: ["1.0.1"],
                  publishedAt: "2023-12-01T00:00:00Z",
                  modifiedAt: null,
                  withdrawnAt: "2024-02-01T00:00:00Z",
                  aliases: [],
                  isMalicious: false,
                  affectsInspectedVersion: true,
                  matchedAffectedVersionRanges: [">= 1.0.0"],
                  duplicateIds: [],
                },
              ],
              pageInfo: { hasNextPage: false, endCursor: null, totalCount: 2 },
            },
          },
        },
      },
    };
    const fetchFn = mock(() => Promise.resolve(jsonResponse(body)));
    const service = new PackageIntelligenceServiceImpl(
      ENDPOINT,
      createMockTokenProvider(),
      asFetchFn(fetchFn),
    );

    const result = await service.packageVulnerabilities({
      registry: "NPM",
      packageName: "shady",
    });

    expect(result.security?.vulnerabilities?.[0]?.isMalicious).toBe(true);
    expect(result.security?.vulnerabilities?.[1]?.withdrawnAt).toBe(
      "2024-02-01T00:00:00Z",
    );
  });
});

describe("PackageIntelligenceServiceImpl — packageChangelog", () => {
  const ENDPOINT = "https://pkgseer.dev";

  it("treats an empty source with no entries as a successful empty selection", async () => {
    const fetchFn = mock(() =>
      Promise.resolve(
        jsonResponse({
          data: {
            packageChangelog: {
              package: { name: "express", registry: "NPM" },
              source: "",
              entries: [],
            },
          },
        }),
      ),
    );
    const service = new PackageIntelligenceServiceImpl(
      ENDPOINT,
      createMockTokenProvider(),
      asFetchFn(fetchFn),
    );

    const result = await service.packageChangelog({
      registry: "NPM",
      view: "verbatim",
      includeJsonFields: true,
      packageName: "express",
    });
    expect(result.source).toBeUndefined();
    expect(result.entries).toEqual([]);
  });

  it("selects timeline fields and omits unused metadata", async () => {
    let capturedBody: string | undefined;
    const fetchFn = mock((_url: string, init?: RequestInit) => {
      capturedBody = init?.body as string;
      return Promise.resolve(
        jsonResponse({
          data: {
            packageChangelog: {
              package: { name: "express", registry: "NPM" },
              source: "releases",
              entries: [
                {
                  version: "5.0.0",
                  normalizedVersion: "5.0.0",
                  htmlUrl: "https://example.com/release",
                  publishedAt: "2026-01-01T00:00:00Z",
                },
              ],
            },
          },
        }),
      );
    });
    const service = new PackageIntelligenceServiceImpl(
      ENDPOINT,
      createMockTokenProvider(),
      asFetchFn(fetchFn),
    );

    await service.packageChangelog({
      registry: "NPM",
      packageName: "express",
      view: "timeline",
    });

    const parsed = JSON.parse(capturedBody ?? "{}");
    expect(parsed.query).toContain("query PackageChangelog(");
    expect(parsed.query).not.toContain("statements(");
    expect(parsed.query).not.toContain("metadata");
    expect(parsed.query).not.toContain("repoUrl");
    expect(parsed.query).not.toContain("gitRef");
    expect(parsed.query).not.toContain("packageInfo");
    expect(parsed.variables).toEqual({
      registry: "NPM",
      name: "express",
    });
  });

  it("accepts package version entries without a changelog source", async () => {
    const fetchFn = mock(() =>
      Promise.resolve(
        jsonResponse({
          data: {
            packageChangelog: {
              package: { name: "react", registry: "NPM" },
              source: null,
              entries: [
                {
                  version: "19.2.5",
                  normalizedVersion: "19.2.5",
                  body: "React Server Components",
                  htmlUrl: null,
                  publishedAt: "2026-04-08T00:00:00Z",
                },
              ],
            },
          },
        }),
      ),
    );
    const service = new PackageIntelligenceServiceImpl(
      ENDPOINT,
      createMockTokenProvider(),
      asFetchFn(fetchFn),
    );

    const result = await service.packageChangelog({
      registry: "NPM",
      view: "verbatim",
      includeJsonFields: true,
      packageName: "react",
    });

    expect(result.source).toBeUndefined();
    expect(result.entries[0]?.version).toBe("19.2.5");
  });

  it("normalizes an empty changelog source to absent when entries are present", async () => {
    const fetchFn = mock(() =>
      Promise.resolve(
        jsonResponse({
          data: {
            packageChangelog: {
              package: { name: "react", registry: "NPM" },
              source: "",
              entries: [
                {
                  version: "19.2.5",
                  normalizedVersion: "19.2.5",
                  body: null,
                  htmlUrl: null,
                  publishedAt: "2026-04-08T00:00:00Z",
                },
              ],
            },
          },
        }),
      ),
    );
    const service = new PackageIntelligenceServiceImpl(
      ENDPOINT,
      createMockTokenProvider(),
      asFetchFn(fetchFn),
    );

    const result = await service.packageChangelog({
      registry: "NPM",
      view: "verbatim",
      includeJsonFields: true,
      packageName: "react",
    });

    expect(result.source).toBeUndefined();
    expect(result.entries).toHaveLength(1);
  });

  it("selects exact packageInfo changelog fields and maps resolved identity", async () => {
    let capturedBody: string | undefined;
    const fetchFn = mock((_url: string, init?: RequestInit) => {
      capturedBody = init?.body as string;
      return Promise.resolve(
        jsonResponse({
          data: {
            packageInfo: {
              selectedVersion: {
                resolvedVersion: "5.2.1",
                changelog: {
                  detailSource: "RELEASES",
                  hasChangelog: true,
                  entry: {
                    normalizedVersion: "5.2.1",
                    body: "## Patch",
                    htmlUrl:
                      "https://github.com/expressjs/express/releases/tag/5.2.1",
                    publishedAt: "2026-01-15T12:00:00Z",
                  },
                },
              },
            },
          },
        }),
      );
    });
    const service = new PackageIntelligenceServiceImpl(
      ENDPOINT,
      createMockTokenProvider(),
      asFetchFn(fetchFn),
    );

    const result = await service.packageChangelog({
      registry: "NPM",
      view: "verbatim",
      includeJsonFields: true,
      packageName: "express",
      version: "^5.0.0",
    });

    const parsed = JSON.parse(capturedBody ?? "{}");
    expect(parsed.query).toContain("query PackageChangelogExact(");
    expect(parsed.query).toContain("packageInfo(");
    expect(parsed.query).toContain("resolvedVersion");
    expect(parsed.query).toContain("detailSource");
    expect(parsed.query).toContain("hasChangelog");
    expect(parsed.query).not.toContain("statements(");
    expect(parsed.query).not.toContain("requestedVersion");
    expect(parsed.query).not.toContain("packageChangelog(");
    expect(parsed.query).not.toContain("repoUrl");
    expect(parsed.query).not.toContain("isLatest");
    expect(parsed.variables).toEqual({
      registry: "NPM",
      name: "express",
      version: "^5.0.0",
    });
    expect(result.source).toBe("releases");
    expect(result.entries).toEqual([
      {
        version: "5.2.1",
        normalizedVersion: "5.2.1",
        body: "## Patch",
        htmlUrl: "https://github.com/expressjs/express/releases/tag/5.2.1",
        publishedAt: "2026-01-15T12:00:00Z",
        hasChangelog: true,
      },
    ]);
  });

  it("returns a successful exact release without notes", async () => {
    let capturedBody: string | undefined;
    const fetchFn = mock((_url: string, init?: RequestInit) => {
      capturedBody = init?.body as string;
      return Promise.resolve(
        jsonResponse({
          data: {
            packageInfo: {
              selectedVersion: {
                resolvedVersion: "5.2.1",
                changelog: {
                  detailSource: "PACKAGE_VERSION",
                  hasChangelog: false,
                  entry: {
                    normalizedVersion: "5.2.1",
                    body: null,
                    htmlUrl: null,
                    publishedAt: null,
                  },
                },
              },
            },
          },
        }),
      );
    });
    const service = new PackageIntelligenceServiceImpl(
      ENDPOINT,
      createMockTokenProvider(),
      asFetchFn(fetchFn),
    );

    const result = await service.packageChangelog({
      registry: "NPM",
      packageName: "express",
      version: "5.2.1",
      view: "timeline",
    });
    const parsed = JSON.parse(capturedBody ?? "{}");
    expect(parsed.variables).toEqual({
      registry: "NPM",
      name: "express",
      version: "5.2.1",
    });
    expect(result.source).toBe("package_version");
    expect(result.entries[0]).toMatchObject({
      version: "5.2.1",
      hasChangelog: false,
    });
    expect(result.entries[0]?.body).toBeUndefined();
  });

  it("accepts an exact no-notes payload with a null changelog entry", async () => {
    const fetchFn = mock(() =>
      Promise.resolve(
        jsonResponse({
          data: {
            packageInfo: {
              selectedVersion: {
                resolvedVersion: "0.0.1",
                changelog: {
                  detailSource: null,
                  hasChangelog: false,
                  entry: null,
                },
              },
            },
          },
        }),
      ),
    );
    const service = new PackageIntelligenceServiceImpl(
      ENDPOINT,
      createMockTokenProvider(),
      asFetchFn(fetchFn),
    );

    const result = await service.packageChangelog({
      registry: "NPM",
      view: "verbatim",
      includeJsonFields: true,
      packageName: "tiny-empty",
      version: "0.0.1",
    });
    expect(result.source).toBeUndefined();
    expect(result.entries).toEqual([
      {
        version: "0.0.1",
        hasChangelog: false,
      },
    ]);
  });

  it("promotes a generic 'no matching version' error to VERSION_NOT_FOUND for an exact pin", async () => {
    const fetchFn = mock(() =>
      Promise.resolve(
        jsonResponse({ errors: [{ message: "No matching version found" }] }),
      ),
    );
    const service = new PackageIntelligenceServiceImpl(
      ENDPOINT,
      createMockTokenProvider(),
      asFetchFn(fetchFn),
    );
    try {
      await service.packageChangelog({
        registry: "NPM",
        view: "verbatim",
        includeJsonFields: true,
        packageName: "express",
        version: "99.99.99",
      });
      throw new Error("expected VERSION_NOT_FOUND promotion");
    } catch (err) {
      expect(err).toBeInstanceOf(PackageIntelligenceVersionNotFoundError);
      const typed = err as PackageIntelligenceVersionNotFoundError;
      expect(typed.packageName).toBe("npm:express");
      expect(typed.requestedVersion).toBe("99.99.99");
    }
  });
});

describe("PackageIntelligenceServiceImpl — package docs targets", () => {
  const ENDPOINT = "https://pkgseer.dev";

  it("selects only consumed lifecycle fields and normalises docs list state", async () => {
    let capturedBody = "";
    const fetchFn = mock((_url: string, init?: RequestInit) => {
      capturedBody = String(init?.body ?? "");
      return Promise.resolve(
        jsonResponse({
          data: {
            listPackageDocs: {
              indexingEstimates: [
                {
                  kind: "REPOSITORY",
                  targets: ["npm:express"],
                  repositoryUrl: null,
                  commitSha: null,
                  unavailableReason: null,
                  estimate: {
                    lowerSeconds: 38,
                    upperSeconds: 57,
                    elapsedSeconds: 4,
                    sampleCount: 9,
                    source: "same_repository_refs",
                  },
                },
              ],
              registry: "NPM",
              packageName: "express",
              codeIndexState: "PROVISIONAL",
              pages: [
                {
                  id: "legacy-crawled-id",
                  readTarget: {
                    target: "https://expressjs.com/en/guide/routing.html",
                  },
                  sourceKind: "CRAWLED",
                  sourceUrl: "https://expressjs.com/source/routing.html",
                  repoUrl: "https://github.com/expressjs/express",
                  gitRef: "release/5.x",
                },
              ],
              pageInfo: { hasNextPage: false },
            },
          },
        }),
      );
    });
    const service = new PackageIntelligenceServiceImpl(
      ENDPOINT,
      createMockTokenProvider(),
      asFetchFn(fetchFn),
    );

    const result = await service.listPackageDocs({
      registry: "NPM",
      packageName: "express",
    });

    const request = JSON.parse(capturedBody) as { query: string };
    expect(request.query).toContain("readTarget { target }");
    expect(request.query).not.toContain("docsReadTarget");
    expect(request.query).toContain("codeIndexState");
    expect(request.query).toContain("indexingEstimates");
    expect(request.query).not.toContain("indexingStatus");
    expect(request.query).not.toContain("indexingRef");
    expect(request.query).not.toContain("targetResolution");
    expect(request.query).not.toContain("availableVersions");
    expect(result.indexingEstimates).toEqual([
      {
        kind: "REPOSITORY",
        targets: ["npm:express"],
        repositoryUrl: undefined,
        commitSha: undefined,
        unavailableReason: undefined,
        estimate: {
          lowerSeconds: 38,
          upperSeconds: 57,
          elapsedSeconds: 4,
          sampleCount: 9,
          source: "same_repository_refs",
        },
      },
    ]);
    expect(result.codeIndexState).toBe("PROVISIONAL");
    expect(result.pages[0]).toMatchObject({
      id: "legacy-crawled-id",
      docsReadTarget: "https://expressjs.com/en/guide/routing.html",
      sourceUrl: "https://expressjs.com/source/routing.html",
      repoUrl: "https://github.com/expressjs/express",
      gitRef: "release/5.x",
    });
  });

  it.each([
    { name: "missing action object", page: {} },
    { name: "null action object", page: { readTarget: null } },
    { name: "missing target", page: { readTarget: {} } },
    { name: "null target", page: { readTarget: { target: null } } },
    { name: "non-string target", page: { readTarget: { target: 42 } } },
    { name: "empty target", page: { readTarget: { target: "" } } },
  ])("rejects $name in docs inventory responses", async ({ page }) => {
    const fetchFn = mock(() =>
      Promise.resolve(
        jsonResponse({
          data: {
            listPackageDocs: {
              indexingEstimates: [],
              pages: [page],
            },
          },
        }),
      ),
    );
    const service = new PackageIntelligenceServiceImpl(
      ENDPOINT,
      createMockTokenProvider(),
      asFetchFn(fetchFn),
    );

    await expect(
      service.listPackageDocs({ registry: "NPM", packageName: "express" }),
    ).rejects.toBeInstanceOf(MalformedPackageIntelligenceResponseError);
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it("passes URL targets through getDocPage and retains all read locators", async () => {
    const docsReadTarget =
      "https://flask.palletsprojects.com/en/stable/design/#the-routing-system";
    let capturedBody = "";
    const fetchFn = mock((_url: string, init?: RequestInit) => {
      capturedBody = String(init?.body ?? "");
      return Promise.resolve(
        jsonResponse({
          data: {
            getDocPage: {
              registry: "NPM",
              packageName: "express",
              sourceKind: "CRAWLED",
              contentRange: {
                startLine: 81,
                endLine: 93,
                totalLines: 219,
                anchor: "the-routing-system",
              },
              page: {
                id: "legacy-crawled-id",
                docsReadTarget,
                content: "routing content",
                sourceKind: "CRAWLED",
                source: { url: docsReadTarget, label: "Routing" },
              },
            },
          },
        }),
      );
    });
    const service = new PackageIntelligenceServiceImpl(
      ENDPOINT,
      createMockTokenProvider(),
      asFetchFn(fetchFn),
    );

    const result = await service.readPackageDoc({ pageId: docsReadTarget });

    const request = JSON.parse(capturedBody) as {
      query: string;
      variables: Record<string, unknown>;
    };
    expect(request.query).toContain("docsReadTarget");
    expect(request.query).toContain("$startLine: Int");
    expect(request.query).toContain("$endLine: Int");
    expect(request.query).toContain("contentRange");
    expect(request.query).toContain("totalLines");
    expect(request.query).not.toContain("contentSafety");
    expect(request.variables.pageId).toBe(docsReadTarget);
    expect(request.variables).toEqual({ pageId: docsReadTarget });
    expect(result.contentRange).toEqual({
      startLine: 81,
      endLine: 93,
      totalLines: 219,
      anchor: "the-routing-system",
    });
    expect(result.page).toMatchObject({
      id: "legacy-crawled-id",
      docsReadTarget,
      source: { url: docsReadTarget },
    });
  });

  it.each([
    [
      { startLine: 10, endLine: 40 },
      { pageId: "opaque:%2Fpage#fragment", startLine: 10, endLine: 40 },
    ],
    [{ startLine: 10 }, { pageId: "opaque:%2Fpage#fragment", startLine: 10 }],
    [{ endLine: 40 }, { pageId: "opaque:%2Fpage#fragment", endLine: 40 }],
  ])(
    "forwards only explicit documentation bounds %#",
    async (bounds, expected) => {
      let capturedBody = "";
      const fetchFn = mock((_url: string, init?: RequestInit) => {
        capturedBody = String(init?.body ?? "");
        return Promise.resolve(
          jsonResponse({
            data: {
              getDocPage: {
                contentRange: {
                  startLine: 10,
                  endLine: 20,
                  totalLines: 20,
                  anchor: null,
                },
                page: {
                  id: "stable-page-id",
                  docsReadTarget: "opaque:%2Fpage#fragment",
                  content: "selection",
                },
              },
            },
          }),
        );
      });
      const service = new PackageIntelligenceServiceImpl(
        ENDPOINT,
        createMockTokenProvider(),
        asFetchFn(fetchFn),
      );

      await service.readPackageDoc({
        pageId: "opaque:%2Fpage#fragment",
        ...bounds,
      });

      const request = JSON.parse(capturedBody) as {
        variables: Record<string, unknown>;
      };
      expect(request.variables).toEqual(expected);
    },
  );

  it("requires contentRange on successful documentation responses", async () => {
    const fetchFn = mock(() =>
      Promise.resolve(
        jsonResponse({
          data: {
            getDocPage: {
              page: {
                id: "stable-page-id",
                docsReadTarget: "stable-page-id",
                content: "content",
              },
            },
          },
        }),
      ),
    );
    const service = new PackageIntelligenceServiceImpl(
      ENDPOINT,
      createMockTokenProvider(),
      asFetchFn(fetchFn),
    );

    await expect(
      service.readPackageDoc({ pageId: "stable-page-id" }),
    ).rejects.toThrow(MalformedPackageIntelligenceResponseError);
  });

  it("accepts the empty-page contentRange contract", async () => {
    const fetchFn = mock(() =>
      Promise.resolve(
        jsonResponse({
          data: {
            getDocPage: {
              contentRange: {
                startLine: null,
                endLine: null,
                totalLines: 0,
                anchor: null,
              },
              page: {
                id: "empty-page",
                docsReadTarget: "empty-page",
                content: "",
              },
            },
          },
        }),
      ),
    );
    const service = new PackageIntelligenceServiceImpl(
      ENDPOINT,
      createMockTokenProvider(),
      asFetchFn(fetchFn),
    );

    const result = await service.readPackageDoc({ pageId: "empty-page" });

    expect(result.contentRange).toEqual({
      startLine: undefined,
      endLine: undefined,
      totalLines: 0,
      anchor: undefined,
    });
  });

  it("rejects nullable bounds on a non-empty documentation page", async () => {
    const fetchFn = mock(() =>
      Promise.resolve(
        jsonResponse({
          data: {
            getDocPage: {
              contentRange: {
                startLine: null,
                endLine: 1,
                totalLines: 1,
                anchor: null,
              },
              page: {
                id: "bad-page",
                docsReadTarget: "bad-page",
                content: "one",
              },
            },
          },
        }),
      ),
    );
    const service = new PackageIntelligenceServiceImpl(
      ENDPOINT,
      createMockTokenProvider(),
      asFetchFn(fetchFn),
    );

    await expect(
      service.readPackageDoc({ pageId: "bad-page" }),
    ).rejects.toThrow(MalformedPackageIntelligenceResponseError);
  });

  it("classifies unresolved documentation sections with their reason", async () => {
    const fetchFn = mock(() =>
      Promise.resolve(
        jsonResponse({
          errors: [
            {
              message: "Documentation section is ambiguous",
              extensions: {
                code: "DOCUMENTATION_SECTION_UNRESOLVED",
                retryable: false,
                reason: "ambiguous",
              },
            },
          ],
        }),
      ),
    );
    const service = new PackageIntelligenceServiceImpl(
      ENDPOINT,
      createMockTokenProvider(),
      asFetchFn(fetchFn),
    );

    try {
      await service.readPackageDoc({
        pageId: "https://docs.example.test/page#duplicate",
      });
      throw new Error("expected unresolved documentation section");
    } catch (error) {
      expect(error).toBeInstanceOf(
        PackageIntelligenceDocumentationSectionUnresolvedError,
      );
      expect(
        (error as PackageIntelligenceDocumentationSectionUnresolvedError)
          .reason,
      ).toBe("ambiguous");
    }
  });
});

describe("PackageIntelligenceServiceImpl — packageDependencies", () => {
  const ENDPOINT = "https://pkgseer.dev";

  const EXPRESS_BODY = {
    data: {
      packageDependencies: {
        package: { name: "express", registry: "NPM", version: "5.2.1" },
        dependencies: {
          direct: [
            { name: "accepts", versionConstraint: "^2.0.0", type: "runtime" },
            { name: "cookie", versionConstraint: "^0.7.1", type: "runtime" },
          ],
          transitive: null,
        },
        dependencyGroups: {
          primaryGroup: null,
          environmentMarkers: null,
          groups: [
            {
              name: "runtime",
              lifecycle: "runtime",
              conditionType: "always",
              conditionValue: null,
              selectionMode: "required",
              exclusiveGroup: null,
              fallbackPriority: null,
              compatibleWith: null,
              defaultEnabled: true,
              dependencies: [
                { name: "accepts", constraint: "^2.0.0" },
                { name: "cookie", constraint: "^0.7.1" },
              ],
            },
          ],
        },
      },
    },
  };

  const ZERO_DEPENDENCY_ISSUES = {
    totalCount: 0,
    deprecatedCount: 0,
    outdatedCount: 0,
    duplicateCount: 0,
    conflictCount: 0,
    deprecatedPackages: [],
    outdatedPackages: [],
    duplicatePackages: [],
    conflicts: [],
  };

  const MINIMAL_DEPENDENCY_GRAPH = {
    formatVersion: 1,
    nodes: [{ registry: "NPM", name: "express", version: "5.2.1" }],
    edges: [],
  };

  function createIssueAnalysisBody(
    options: { dependencyIssues?: unknown; dependencyGraph?: unknown } = {},
  ) {
    const dependencyIssues = Object.hasOwn(options, "dependencyIssues")
      ? options.dependencyIssues
      : ZERO_DEPENDENCY_ISSUES;
    const dependencyGraph = Object.hasOwn(options, "dependencyGraph")
      ? options.dependencyGraph
      : MINIMAL_DEPENDENCY_GRAPH;

    return {
      data: {
        packageDependencies: {
          package: { name: "express", registry: "NPM", version: "5.2.1" },
          dependencies: {
            direct: [],
            transitive: {
              dependencyIssues,
              dependencyGraph,
            },
          },
          dependencyGroups: null,
        },
      },
    };
  }

  function createTransitiveConflictBody(
    includeGraph: boolean,
    dependencyGraph: unknown,
    conflictingEdges: unknown[] = [
      {
        fromIndex: null,
        toIndex: 0,
        versionConstraint: "^1.0.0",
        dependencyType: "runtime",
      },
    ],
  ) {
    return {
      data: {
        packageDependencies: {
          package: { name: "express", registry: "NPM", version: "5.2.1" },
          dependencies: {
            direct: [],
            transitive: {
              ...(includeGraph ? { dependencyGraph } : {}),
              dependencyConflicts: [
                {
                  packageName: "shared",
                  requiredVersions: ["^1.0.0", "^2.0.0"],
                  conflictingEdges,
                },
              ],
            },
          },
          dependencyGroups: null,
        },
      },
    };
  }

  const ISSUE_ANALYSIS_BODY = createIssueAnalysisBody();

  it("maps a happy-path response to DependencyReport", async () => {
    const fetchFn = mock(() => Promise.resolve(jsonResponse(EXPRESS_BODY)));
    const service = new PackageIntelligenceServiceImpl(
      ENDPOINT,
      createMockTokenProvider(),
      asFetchFn(fetchFn),
    );
    const report = await service.packageDependencies({
      registry: "NPM",
      packageName: "express",
    });
    expect(report.package.name).toBe("express");
    expect(report.package.version).toBe("5.2.1");
    expect(report.dependencies?.direct?.length).toBe(2);
    expect(report.dependencyGroups?.groups[0]?.name).toBe("runtime");
  });

  it("sends lifecycle + includeTransitive + maxDepth variables on the wire", async () => {
    let capturedBody: string | undefined;
    const fetchFn = mock((_url: string, init?: RequestInit) => {
      capturedBody = init?.body as string;
      return Promise.resolve(jsonResponse(EXPRESS_BODY));
    });
    const service = new PackageIntelligenceServiceImpl(
      ENDPOINT,
      createMockTokenProvider(),
      asFetchFn(fetchFn),
    );
    await service.packageDependencies({
      registry: "NPM",
      packageName: "express",
      lifecycle: ["runtime", "development"],
      includeTransitive: true,
      maxDepth: 3,
    });
    const parsed = JSON.parse(capturedBody ?? "{}");
    expect(parsed.variables.lifecycle).toEqual(["runtime", "development"]);
    expect(parsed.variables.includeTransitive).toBe(true);
    expect(parsed.variables.includeTransitiveDetails).toBe(true);
    expect(parsed.variables.includeDependencyGraph).toBe(true);
    expect(parsed.variables.includeGroups).toBe(true);
    expect(parsed.variables.maxDepth).toBe(3);
  });

  it.each([
    ["omitted", undefined, undefined, false, false],
    ["explicit false", false, undefined, false, false],
    ["explicit true", true, true, true, true],
  ])(
    "uses a strict issue-analysis selection for %s",
    async (_label, includeDependencyIssues, expectedIncludeTransitive, expectedIncludeDependencyIssues, expectedIncludeDependencyGraph) => {
      let capturedBody: string | undefined;
      const fetchFn = mock((_url: string, init?: RequestInit) => {
        capturedBody = init?.body as string;
        return Promise.resolve(
          jsonResponse(
            includeDependencyIssues === true
              ? ISSUE_ANALYSIS_BODY
              : EXPRESS_BODY,
          ),
        );
      });
      const service = new PackageIntelligenceServiceImpl(
        ENDPOINT,
        createMockTokenProvider(),
        asFetchFn(fetchFn),
      );

      await service.packageDependencies({
        registry: "NPM",
        packageName: "express",
        ...(includeDependencyIssues === undefined
          ? {}
          : { includeDependencyIssues }),
      });

      const parsed = JSON.parse(capturedBody ?? "{}");
      expect(parsed.query).toContain(
        "$includeDependencyIssues: Boolean! = false",
      );
      expect(parsed.query).toContain(
        "dependencyIssues @include(if: $includeDependencyIssues)",
      );
      expect(parsed.variables.includeTransitive).toBe(
        expectedIncludeTransitive,
      );
      expect(parsed.variables.includeDependencyIssues).toBe(
        expectedIncludeDependencyIssues,
      );
      expect(parsed.variables.includeDependencyGraph).toBe(
        expectedIncludeDependencyGraph,
      );
    },
  );

  it("keeps bounded issue analysis on the requested transitive graph", async () => {
    let capturedBody: string | undefined;
    const fetchFn = mock((_url: string, init?: RequestInit) => {
      capturedBody = init?.body as string;
      return Promise.resolve(jsonResponse(ISSUE_ANALYSIS_BODY));
    });
    const service = new PackageIntelligenceServiceImpl(
      ENDPOINT,
      createMockTokenProvider(),
      asFetchFn(fetchFn),
    );

    await service.packageDependencies({
      registry: "NPM",
      packageName: "express",
      includeDependencyIssues: true,
      maxDepth: 4,
    });

    const parsed = JSON.parse(capturedBody ?? "{}");
    expect(parsed.variables).toMatchObject({
      includeTransitive: true,
      includeDependencyIssues: true,
      includeDependencyGraph: true,
      maxDepth: 4,
    });
  });

  it("can skip dependency groups and transitive details while keeping the graph", async () => {
    let capturedBody: string | undefined;
    const fetchFn = mock((_url: string, init?: RequestInit) => {
      capturedBody = init?.body as string;
      return Promise.resolve(jsonResponse(EXPRESS_BODY));
    });
    const service = new PackageIntelligenceServiceImpl(
      ENDPOINT,
      createMockTokenProvider(),
      asFetchFn(fetchFn),
    );
    await service.packageDependencies({
      registry: "NPM",
      packageName: "express",
      includeTransitive: true,
      includeTransitiveDetails: false,
      includeGroups: false,
      maxDepth: 1,
    });
    const parsed = JSON.parse(capturedBody ?? "{}");
    expect(parsed.variables.includeTransitive).toBe(true);
    expect(parsed.variables.includeDependencyGraph).toBe(true);
    expect(parsed.variables.includeTransitiveDetails).toBe(false);
    expect(parsed.variables.includeGroups).toBe(false);
  });

  it("normalizes selected dependency issue categories and conflict edges", async () => {
    const body = {
      data: {
        packageDependencies: {
          package: { name: "express", registry: "NPM", version: "5.2.1" },
          dependencies: {
            direct: [],
            transitive: {
              dependencyGraph: {
                formatVersion: 1,
                nodes: [
                  { registry: "NPM", name: "express", version: "5.2.1" },
                  {
                    registry: "NPM",
                    name: "parent-package",
                    version: "1.0.0",
                  },
                  {
                    registry: "NPM",
                    name: "conflicted-package",
                    version: "1.0.0",
                  },
                  {
                    registry: "NPM",
                    name: "conflicted-package",
                    version: "2.0.0",
                  },
                ],
                edges: [],
              },
              dependencyIssues: {
                totalCount: 4,
                deprecatedCount: 1,
                outdatedCount: 1,
                duplicateCount: 1,
                conflictCount: 1,
                deprecatedPackages: [
                  {
                    registry: "NPM",
                    name: "old-package",
                    versions: ["1.0.0"],
                    reasons: [{ version: "1.0.0", reason: "Use new-package" }],
                  },
                ],
                outdatedPackages: [
                  {
                    registry: "NPM",
                    name: "stale-package",
                    latestVersion: "2.0.0",
                    severity: "HIGH",
                    versions: [{ version: "1.0.0", severity: "HIGH" }],
                    repositoryUrl: "https://example.test/stale-package",
                  },
                ],
                duplicatePackages: [
                  {
                    registry: "NPM",
                    name: "duplicate-package",
                    versions: ["1.0.0", "2.0.0"],
                  },
                ],
                conflicts: [
                  {
                    registry: "NPM",
                    name: "conflicted-package",
                    versions: ["1.0.0", "2.0.0"],
                    requiredVersions: ["^1.0.0", "^2.0.0"],
                    conflictingEdges: [
                      {
                        fromIndex: null,
                        toIndex: 2,
                        versionConstraint: "^1.0.0",
                        dependencyType: "runtime",
                      },
                      {
                        fromIndex: 1,
                        toIndex: 3,
                        versionConstraint: "^2.0.0",
                        dependencyType: "peer",
                      },
                    ],
                  },
                ],
              },
            },
          },
          dependencyGroups: null,
        },
      },
    };
    const fetchFn = mock(() => Promise.resolve(jsonResponse(body)));
    const service = new PackageIntelligenceServiceImpl(
      ENDPOINT,
      createMockTokenProvider(),
      asFetchFn(fetchFn),
    );

    const report = await service.packageDependencies({
      registry: "NPM",
      packageName: "express",
      includeDependencyIssues: true,
    });

    expect(report.dependencies?.transitive?.dependencyIssues).toEqual({
      totalCount: 4,
      deprecatedCount: 1,
      outdatedCount: 1,
      duplicateCount: 1,
      conflictCount: 1,
      deprecatedPackages: [
        {
          registry: "NPM",
          name: "old-package",
          versions: ["1.0.0"],
          reasons: [{ version: "1.0.0", reason: "Use new-package" }],
        },
      ],
      outdatedPackages: [
        {
          registry: "NPM",
          name: "stale-package",
          latestVersion: "2.0.0",
          severity: "HIGH",
          versions: [{ version: "1.0.0", severity: "HIGH" }],
          repositoryUrl: "https://example.test/stale-package",
        },
      ],
      duplicatePackages: [
        {
          registry: "NPM",
          name: "duplicate-package",
          versions: ["1.0.0", "2.0.0"],
        },
      ],
      conflicts: [
        {
          registry: "NPM",
          name: "conflicted-package",
          versions: ["1.0.0", "2.0.0"],
          requiredVersions: ["^1.0.0", "^2.0.0"],
          conflictingEdges: [
            {
              fromIndex: undefined,
              toIndex: 2,
              versionConstraint: "^1.0.0",
              dependencyType: "runtime",
            },
            {
              fromIndex: 1,
              toIndex: 3,
              versionConstraint: "^2.0.0",
              dependencyType: "peer",
            },
          ],
        },
      ],
    });
  });

  it.each([
    [
      "missing issue summary",
      { dependencyIssues: undefined },
      "Dependency issue analysis response missing dependency issues.",
    ],
    [
      "null issue summary",
      { dependencyIssues: null },
      "Dependency issue analysis response missing dependency issues.",
    ],
    [
      "missing companion graph",
      { dependencyGraph: undefined },
      "Dependency issue analysis response missing dependency graph.",
    ],
    [
      "null companion graph",
      { dependencyGraph: null },
      "Dependency issue analysis response missing dependency graph.",
    ],
  ] as const)(
    "rejects explicit issue analysis with %s",
    async (_label, options, message) => {
      const fetchFn = mock(() =>
        Promise.resolve(jsonResponse(createIssueAnalysisBody(options))),
      );
      const service = new PackageIntelligenceServiceImpl(
        ENDPOINT,
        createMockTokenProvider(),
        asFetchFn(fetchFn),
      );

      const result = await service
        .packageDependencies({
          registry: "NPM",
          packageName: "express",
          includeDependencyIssues: true,
        })
        .catch((error: unknown) => error);

      expect(result).toBeInstanceOf(MalformedPackageIntelligenceResponseError);
      expect(result).toMatchObject({ message });
    },
  );

  it.each([
    ["missing", false, undefined],
    ["null", true, null],
  ] as const)(
    "rejects ordinary transitive conflicts with %s dependency graph when edges are present",
    async (_label, includeGraph, dependencyGraph) => {
      const fetchFn = mock(() =>
        Promise.resolve(
          jsonResponse(
            createTransitiveConflictBody(includeGraph, dependencyGraph),
          ),
        ),
      );
      const service = new PackageIntelligenceServiceImpl(
        ENDPOINT,
        createMockTokenProvider(),
        asFetchFn(fetchFn),
      );

      const result = await service
        .packageDependencies({
          registry: "NPM",
          packageName: "express",
          includeTransitive: true,
        })
        .catch((error: unknown) => error);

      expect(result).toBeInstanceOf(MalformedPackageIntelligenceResponseError);
      expect(result).toMatchObject({
        message:
          "Transitive dependency conflict edges response missing dependency graph.",
      });
    },
  );

  it("accepts edge-free ordinary conflicts without a dependency graph", async () => {
    const fetchFn = mock(() =>
      Promise.resolve(
        jsonResponse(createTransitiveConflictBody(true, null, [])),
      ),
    );
    const service = new PackageIntelligenceServiceImpl(
      ENDPOINT,
      createMockTokenProvider(),
      asFetchFn(fetchFn),
    );

    const report = await service.packageDependencies({
      registry: "NPM",
      packageName: "express",
      includeTransitive: true,
    });

    expect(report.dependencies?.transitive?.dependencyConflicts).toEqual([
      {
        packageName: "shared",
        requiredVersions: ["^1.0.0", "^2.0.0"],
        conflictingEdges: [],
      },
    ]);
  });

  it("omits lifecycle when empty array (treated as 'no filter')", async () => {
    let capturedBody: string | undefined;
    const fetchFn = mock((_url: string, init?: RequestInit) => {
      capturedBody = init?.body as string;
      return Promise.resolve(jsonResponse(EXPRESS_BODY));
    });
    const service = new PackageIntelligenceServiceImpl(
      ENDPOINT,
      createMockTokenProvider(),
      asFetchFn(fetchFn),
    );
    await service.packageDependencies({
      registry: "NPM",
      packageName: "express",
      lifecycle: [],
    });
    const parsed = JSON.parse(capturedBody ?? "{}");
    expect(parsed.variables.lifecycle).toBeUndefined();
  });

  it("promotes a generic 'no matching version' error to VERSION_NOT_FOUND when version was requested", async () => {
    const fetchFn = mock(() =>
      Promise.resolve(
        jsonResponse({ errors: [{ message: "No matching version found" }] }),
      ),
    );
    const service = new PackageIntelligenceServiceImpl(
      ENDPOINT,
      createMockTokenProvider(),
      asFetchFn(fetchFn),
    );
    try {
      await service.packageDependencies({
        registry: "NPM",
        packageName: "express",
        version: "99.99.99",
      });
      throw new Error("expected VERSION_NOT_FOUND promotion");
    } catch (err) {
      expect(err).toBeInstanceOf(PackageIntelligenceVersionNotFoundError);
      const typed = err as PackageIntelligenceVersionNotFoundError;
      expect(typed.packageName).toBe("npm:express");
      expect(typed.requestedVersion).toBe("99.99.99");
    }
  });

  it("does NOT promote when graphqlCode is present", async () => {
    const fetchFn = mock(() =>
      Promise.resolve(
        jsonResponse({
          errors: [
            {
              message: "no matching version (backend mid-recovery)",
              extensions: { code: "INTERNAL_ERROR" },
            },
          ],
        }),
      ),
    );
    const service = new PackageIntelligenceServiceImpl(
      ENDPOINT,
      createMockTokenProvider(),
      asFetchFn(fetchFn),
    );
    try {
      await service.packageDependencies({
        registry: "NPM",
        packageName: "express",
        version: "99.99.99",
      });
      throw new Error("expected BackendError");
    } catch (err) {
      expect(err).not.toBeInstanceOf(PackageIntelligenceVersionNotFoundError);
      expect(err).toBeInstanceOf(PackageIntelligenceBackendError);
    }
  });

  it("classifies typed VERSION_NOT_FOUND response with structured details", async () => {
    const fetchFn = mock(() =>
      Promise.resolve(
        jsonResponse({
          errors: [
            {
              message: "version missing",
              extensions: {
                code: "VERSION_NOT_FOUND",
                package: "npm:express",
                requested_version: "99.0.0",
                available_package_versions: ["5.2.1", "5.2.0"],
              },
            },
          ],
        }),
      ),
    );
    const service = new PackageIntelligenceServiceImpl(
      ENDPOINT,
      createMockTokenProvider(),
      asFetchFn(fetchFn),
    );
    try {
      await service.packageDependencies({
        registry: "NPM",
        packageName: "express",
        version: "99.0.0",
      });
      throw new Error("expected VERSION_NOT_FOUND");
    } catch (err) {
      expect(err).toBeInstanceOf(PackageIntelligenceVersionNotFoundError);
      const typed = err as PackageIntelligenceVersionNotFoundError;
      expect(typed.availableVersions).toEqual(["5.2.1", "5.2.0"]);
    }
  });

  it("throws Malformed when package.name or package.version is missing", async () => {
    const body = {
      data: {
        packageDependencies: {
          package: { name: null, registry: "NPM", version: "5.2.1" },
          dependencies: null,
          dependencyGroups: null,
        },
      },
    };
    const fetchFn = mock(() => Promise.resolve(jsonResponse(body)));
    const service = new PackageIntelligenceServiceImpl(
      ENDPOINT,
      createMockTokenProvider(),
      asFetchFn(fetchFn),
    );
    await expect(
      service.packageDependencies({ registry: "NPM", packageName: "x" }),
    ).rejects.toBeInstanceOf(MalformedPackageIntelligenceResponseError);
  });

  it("throws Malformed when a direct[] entry has a null name (no silent empty-string coercion)", async () => {
    const body = {
      data: {
        packageDependencies: {
          package: { name: "express", registry: "NPM", version: "5.2.1" },
          dependencies: {
            direct: [
              { name: null, versionConstraint: "^1.0.0", type: "runtime" },
            ],
            transitive: null,
          },
          dependencyGroups: null,
        },
      },
    };
    const fetchFn = mock(() => Promise.resolve(jsonResponse(body)));
    const service = new PackageIntelligenceServiceImpl(
      ENDPOINT,
      createMockTokenProvider(),
      asFetchFn(fetchFn),
    );
    await expect(
      service.packageDependencies({ registry: "NPM", packageName: "x" }),
    ).rejects.toBeInstanceOf(MalformedPackageIntelligenceResponseError);
  });
});

describe("packageSummaryBatch", () => {
  const ENDPOINT = "https://pkgseer.dev";
  const exact = {
    registry: "NPM",
    packageName: "express",
    version: "4.21.2",
  } as const;
  const missing = { ...exact, version: "99.0.0" };
  const prefix = {
    registry: "PYPI",
    packageName: "requests",
    version: "2.32",
  } as const;
  const unpinned = { registry: "NPM", packageName: "express" } as const;

  function info(name: string, resolvedVersion: string): object {
    return {
      package: { name },
      selectedVersion: { resolvedVersion, isLatest: false },
    };
  }

  it.each([
    [false, false, 124],
    [true, false, 169],
    [true, true, 157],
  ] as const)(
    "uses one qualified operation for ordered targets (detailed=%s, compact JSON=%s)",
    async (includeVerboseFields, compactJson, fieldBudget) => {
      const targets = [unpinned, exact, prefix, exact];
      const wire = mock((_url: unknown, _init?: RequestInit) =>
        Promise.resolve(
          jsonResponse({
            data: {
              packageInfoBatch: [
                { info: info("express", "5.2.1") },
                { info: info("express", "4.21.2") },
                { info: info("requests", "2.32.5") },
                { info: info("express", "4.21.2") },
              ],
            },
          }),
        ),
      );
      const service = new PackageIntelligenceServiceImpl(
        ENDPOINT,
        createMockTokenProvider(),
        asFetchFn(wire),
      );
      const results = await service.packageSummaryBatch({
        targets,
        includeVerboseFields,
        compactJson,
      });
      expect(wire).toHaveBeenCalledTimes(1);
      const { query, variables } = JSON.parse(
        String(wire.mock.calls[0]?.[1]?.body),
      );
      expect(variables).toEqual({
        includeVerboseFields,
        targets: [
          { registry: "NPM", name: "express" },
          { registry: "NPM", name: "express", version: "4.21.2" },
          { registry: "PYPI", name: "requests", version: "2.32" },
          { registry: "NPM", name: "express", version: "4.21.2" },
        ],
      });
      expect(query).toContain(
        "query PackageInfoBatch($targets: [PackageInfoTargetInput!]!, $includeVerboseFields: Boolean!)",
      );
      expect(query).toContain(
        !includeVerboseFields || compactJson
          ? "corpusChecks { corpus state acquisitionStatus }"
          : "corpusChecks { corpus state acquisitionStatus lastSuccessAt lastFullSuccessAt }",
      );
      expect(query).not.toMatch(/\b(?:registry|requestedVersion)\b/);
      expect(query.includes("identifiedExpression")).toBe(includeVerboseFields);
      expect(query.includes("publisherEvidence")).toBe(includeVerboseFields);
      expect(query.includes("readTarget")).toBe(includeVerboseFields);
      expect(query.includes("fileSelection { blockers { path } }")).toBe(
        includeVerboseFields,
      );
      expect(query.includes("publishedArtifacts")).toBe(
        includeVerboseFields && !compactJson,
      );
      expect(query).not.toMatch(
        /\b(content|originalText|bytesBase64|escapedText)\b/,
      );
      expect(query).toContain("upstreamSupport");
      expect(query).toContain("statusEvidence { source observedAt");
      expect(query.includes("observedAt status")).toBe(includeVerboseFields);
      expect(query.includes("observedAt status authority method")).toBe(
        includeVerboseFields && !compactJson,
      );
      expect(query.includes("authority")).toBe(includeVerboseFields);
      // Static field counts are a growth alarm, not the server's weighted cost.
      // Count this operation's selections, excluding arguments, directives,
      // fragment type conditions and aliases.
      const fields = query
        .slice(query.indexOf("{"))
        .replace(/@include|\([^)]*\)|\.\.\. on \w+|\w+:/g, "")
        .match(/\w+/g);
      expect(
        fields?.length,
        "Recheck the 30-target budget with GITHITS_ENV=dev bun run smoke:cli -- --case pkg_info before raising this ceiling",
      ).toBeLessThanOrEqual(fieldBudget);
      expect(results[2]).toMatchObject({
        info: {
          requestedVersion: "2.32",
          package: { registry: "pypi", name: "requests", version: "2.32.5" },
        },
      });
      expect(query).toMatch(/\blatestVersion\s*\n/);
      expect(query).toContain(
        includeVerboseFields
          ? "coverageGaps { check reason message nextStep retryAt progress }"
          : "coverageGaps { check reason message nextStep retryAt progress advisoryId }",
      );
      expect(query).toContain(
        "releaseValue @include(if: $includeVerboseFields)",
      );
      expect(query).toContain("recent @include(if: $includeVerboseFields)");
      expect(query).toMatch(
        /\.\.\. on PackageInfoDefaultItem\s*\{\s*info\s*\{\s*selectedVersion\s*\{\s*recentChangelogs\(limit: 3\) @include\(if: \$includeVerboseFields\)/,
      );
      expect(query).toMatch(
        /\.\.\. on PackageInfoExplicitItem\s*\{\s*info\s*\{\s*selectedVersion\s*\{\s*changelog @include\(if: \$includeVerboseFields\)/,
      );
      expect(
        results.map((item) => "info" in item && item.info.package.version),
      ).toEqual(["5.2.1", "4.21.2", "2.32.5", "4.21.2"]);
    },
  );

  it.each([
    ["text", { includeVerboseFields: false }],
    ["compact JSON", { includeVerboseFields: true, compactJson: true }],
    ["full evidence", { includeVerboseFields: true }],
  ] as const)(
    "sends 30 targets in one request with repository availability for %s",
    async (_mode, fields) => {
      const requests: Array<{ query: string; size: number }> = [];
      const wire = mock((_url: unknown, init?: RequestInit) => {
        const { query, variables } = JSON.parse(String(init?.body));
        const { targets } = variables;
        requests.push({ query, size: targets.length });
        return Promise.resolve(
          jsonResponse({
            data: {
              packageInfoBatch: targets.map((target: { name: string }) => ({
                info: info(target.name, "1.0.0"),
              })),
            },
          }),
        );
      });
      const names = Array.from(
        { length: 30 },
        (_, index) => `package-${index}`,
      );
      const results = await new PackageIntelligenceServiceImpl(
        ENDPOINT,
        createMockTokenProvider(),
        asFetchFn(wire),
      ).packageSummaryBatch({
        targets: names.map((packageName) => ({ registry: "NPM", packageName })),
        ...fields,
      });
      expect(requests.map(({ size }) => size)).toEqual([30]);
      expect(requests[0]?.query).toMatch(
        /githubRepository \{[^}]*\bobservedAt\s+availability\s+availabilityCheckedAt\s*\}/,
      );
      expect(
        results.map((item) => "info" in item && item.info.package.name),
      ).toEqual(names);
    },
  );

  it("keeps unresolved publisher links and exact archive retrieval coordinates on their releases", async () => {
    const unresolved = {
      displayValue: "See license URL",
      identifiedExpression: null,
      publisherEvidence: {
        observations: [
          {
            observation: {
              scope: "RELEASE",
              field: "licenseUrl",
              statements: ["https://example.org/license"],
            },
          },
        ],
      },
      repositoryInspectionAttempt: {
        state: "failed",
        cause: ["version_not_resolved"],
      },
      limitations: [
        {
          code: "REFERENCE_UNREAD",
          source: "PUBLISHER",
          message: "Unread reference.",
        },
      ],
    };
    const archive = {
      identifiedExpression: "zlib-acknowledgement",
      kind: "PUBLISHED_ARTIFACT",
      publishedArtifacts: [
        {
          archiveUrl: "https://example.org/nunit.nupkg",
          files: [
            {
              originalAvailable: true,
              retrieval: {
                path: "./license.txt",
                archiveSha256: "a".repeat(64),
                readerRevision: 1,
              },
            },
          ],
        },
      ],
    };
    const targets = [
      { registry: "NUGET", packageName: "log4net", version: "2.0.3" },
      { registry: "NUGET", packageName: "NUnit", version: "2.6.4" },
    ] as const;
    const wire = mock(() =>
      Promise.resolve(
        jsonResponse({
          data: {
            packageInfoBatch: targets.map(
              ({ packageName, version }, index) => ({
                info: {
                  package: { name: packageName },
                  selectedVersion: {
                    resolvedVersion: version,
                    isLatest: false,
                    licenseInfo: [unresolved, archive][index],
                  },
                },
              }),
            ),
          },
        }),
      ),
    );
    const service = new PackageIntelligenceServiceImpl(
      ENDPOINT,
      createMockTokenProvider(),
      asFetchFn(wire),
    );
    const results = await service.packageSummaryBatch({
      targets,
      includeVerboseFields: true,
    });
    expect(results).toMatchObject([
      { info: { package: { version: "2.0.3", licenseInfo: unresolved } } },
      { info: { package: { version: "2.6.4", licenseInfo: archive } } },
    ]);
  });

  it("keeps typed withdrawal, lookup, validation and nullable evidence errors at their index", async () => {
    const selected = {
      ...HAPPY_BODY.data.packageInfo,
      selectedVersion: {
        requestedVersion: "4.21.2",
        resolvedVersion: "4.21.2",
        isLatest: false,
        changelog: null,
      },
    };
    const wire = mock(() =>
      Promise.resolve(
        jsonResponse({
          data: {
            packageInfoBatch: [
              { info: null },
              { info: selected },
              { info: null },
              { info: selected },
              { info: null },
            ],
          },
          errors: [
            {
              path: [
                "packageInfoBatch",
                1,
                "info",
                "selectedVersion",
                "changelog",
              ],
              message: "Private changelog source detail",
              extensions: { code: "NOT_FOUND", internal: "Private extension" },
            },
            {
              path: ["packageInfoBatch", 0, "info"],
              message: "Version unavailable",
              extensions: {
                code: "VERSION_NOT_FOUND",
                package: "npm:express",
                requested_version: "99.0.0",
                available_package_versions: ["4.21.2"],
              },
            },
            {
              path: ["packageInfoBatch", 2, "info"],
              message: "Invalid selector",
              extensions: { code: "VALIDATION_ERROR" },
            },
            {
              path: ["packageInfoBatch", 4, "info"],
              message:
                "Package withdrawn from registry; confirm a replacement.",
              extensions: {
                code: "PACKAGE_NOT_FOUND",
                reason: "registry_withdrawn",
              },
            },
          ],
        }),
      ),
    );
    const service = new PackageIntelligenceServiceImpl(
      ENDPOINT,
      createMockTokenProvider(),
      asFetchFn(wire),
    );
    const results = await service.packageSummaryBatch({
      targets: [missing, exact, { ...exact, version: "^4" }, exact, missing],
    });
    expect(results[0]).toMatchObject({
      error: {
        name: "PackageIntelligenceVersionNotFoundError",
        availableVersions: ["4.21.2"],
      },
    });
    expect(results[1]).toMatchObject({
      info: { package: { version: "4.21.2" } },
      fieldErrors: [
        {
          path: ["selectedVersion", "changelog"],
          code: "NOT_FOUND",
          retryable: false,
        },
      ],
    });
    expect(JSON.stringify(results[1])).not.toContain("Private");
    expect(results[2]).toMatchObject({
      error: { name: "PackageIntelligenceValidationError" },
    });
    expect(results[3]).toMatchObject({
      info: { package: { version: "4.21.2" } },
    });
    expect(results[3]).not.toHaveProperty("fieldErrors");
    expect(results[4]).toMatchObject({
      error: {
        name: "PackageIntelligenceTargetNotFoundError",
        message: "Package withdrawn from registry; confirm a replacement.",
        reason: "registry_withdrawn",
      },
    });
  });

  it.each([
    [
      "unscoped",
      {
        path: ["packageInfoBatch"],
        message: "Forbidden",
        extensions: { code: "FORBIDDEN" },
      },
    ],
    [
      "item-scoped",
      {
        path: ["packageInfoBatch", 0, "info"],
        message: "Forbidden",
        extensions: { code: "FORBIDDEN" },
      },
    ],
  ])("raises %s access errors for the whole call", async (_label, error) => {
    const service = new PackageIntelligenceServiceImpl(
      ENDPOINT,
      createMockTokenProvider(),
      asFetchFn(
        mock(() =>
          Promise.resolve(
            jsonResponse({
              data: { packageInfoBatch: [{ info: null }] },
              errors: [error],
            }),
          ),
        ),
      ),
    );
    await expect(
      service.packageSummaryBatch({ targets: [exact] }),
    ).rejects.toBeInstanceOf(PackageIntelligenceAccessError);
  });

  it("rejects a response with missing positions", async () => {
    const service = new PackageIntelligenceServiceImpl(
      ENDPOINT,
      createMockTokenProvider(),
      asFetchFn(
        mock(() =>
          Promise.resolve(jsonResponse({ data: { packageInfoBatch: [] } })),
        ),
      ),
    );
    await expect(
      service.packageSummaryBatch({ targets: [exact] }),
    ).rejects.toBeInstanceOf(MalformedPackageIntelligenceResponseError);
  });
});

describe("package overview undecided counts", () => {
  const ENDPOINT = "https://pkgseer.dev";
  const text =
    "coverageGaps { check reason message nextStep retryAt progress advisoryId advisoryCount component componentVersion platform } componentCoverage { component componentVersion platform unresolvedAdvisoryCount continuingAdvisoryCount } undecidedOutsideComponentsCount";
  const counts = {
    componentCoverage: [
      {
        component: "libfoo",
        componentVersion: "2.1.0",
        platform: "manylinux_2_28_x86_64",
        unresolvedAdvisoryCount: 2,
        continuingAdvisoryCount: 1,
      },
    ],
    undecidedOutsideComponentsCount: 1,
  };
  const body = (extra: object) => ({
    data: {
      packageInfo: {
        ...HAPPY_BODY.data.packageInfo,
        security: { ...HAPPY_BODY.data.packageInfo.security, ...extra },
      },
    },
  });
  const capture = (response: object) => {
    const wire = mock((_url: unknown, _init?: RequestInit) =>
      Promise.resolve(jsonResponse(response)),
    );
    const service = new PackageIntelligenceServiceImpl(
      ENDPOINT,
      createMockTokenProvider(),
      asFetchFn(wire),
    );
    const query = () =>
      String(JSON.parse(String(wire.mock.calls[0]?.[1]?.body)).query);
    return { service, query };
  };

  it.each([false, true])(
    "selects row counts, never IDs or reasons, for overview text only (verbose=%s)",
    async (includeVerboseFields) => {
      for (const view of ["text", "json", undefined] as const) {
        const { service, query } = capture(body({}));
        await service.packageSummary({
          registry: "NPM",
          packageName: "express",
          includeVerboseFields,
          view,
        });
        const selection = query().replace(/\s+/g, " ");
        expect(selection.includes(text), String(view)).toBe(view === "text");
        expect(selection).not.toContain("reasons");
        expect(selection).not.toContain("advisoryIds");
      }
    },
  );

  it.each([
    [false, false],
    [true, false],
    [true, true],
  ] as const)(
    "selects the counts in batch text, never in JSON (verbose=%s, compact JSON=%s)",
    async (includeVerboseFields, compactJson) => {
      for (const view of ["text", "json"] as const) {
        if (compactJson && view === "text") continue;
        const { service, query } = capture({ data: { packageInfoBatch: [] } });
        await service
          .packageSummaryBatch({
            targets: [{ registry: "NPM", packageName: "express" }],
            includeVerboseFields,
            compactJson,
            view,
          })
          .catch(() => undefined);
        const selection = query().replace(/\s+/g, " ");
        expect(selection.includes(text), view).toBe(view === "text");
        expect(selection.includes("componentCoverage"), view).toBe(
          view === "text",
        );
        expect(selection).not.toContain("reasons");
        expect(selection).not.toContain("advisoryIds");
      }
    },
  );

  it("decodes the counts, and JSON views without them leave them absent", async () => {
    const served = capture(body(counts));
    const result = await served.service.packageSummary({
      registry: "NPM",
      packageName: "express",
      view: "text",
    });
    expect(result.security).toMatchObject(counts);
    const json = await capture(body({})).service.packageSummary({
      registry: "NPM",
      packageName: "express",
      view: "json",
    });
    expect(json.security?.componentCoverage).toBeUndefined();
    expect(json.security?.undecidedOutsideComponentsCount).toBeUndefined();
  });

  const bands = "critical high medium low unscored";
  const releaseCounts = (view: string | undefined): string =>
    `affectedSeveritySummary { ${view === "text" ? "" : "highestScore "}${bands} } affectedMalwareCount undecidedBundledAdvisoryCount versionMatchedBundledAdvisoryCount versionMatchedBundledSeveritySummary { ${view === "text" ? "" : "highestScore "}${bands} }`;

  it.each([false, true])(
    "selects the release counts once, with the highest score for JSON only (verbose=%s)",
    async (includeVerboseFields) => {
      for (const view of ["text", "json", undefined] as const) {
        const single = capture(body({}));
        await single.service.packageSummary({
          registry: "NPM",
          packageName: "express",
          includeVerboseFields,
          view,
        });
        const batch = capture({ data: { packageInfoBatch: [] } });
        await batch.service
          .packageSummaryBatch({
            targets: [{ registry: "NPM", packageName: "express" }],
            includeVerboseFields,
            view,
          })
          .catch(() => undefined);
        for (const { query } of [single, batch]) {
          const selection = query().replace(/\s+/g, " ");
          expect(
            selection.split(releaseCounts(view)),
            String(view),
          ).toHaveLength(2);
          expect(selection.includes("highestScore")).toBe(view !== "text");
        }
      }
    },
  );

  it("selects no release counts for the vulnerability report", async () => {
    const { service, query } = capture(VULNS_HAPPY_BODY);
    await service.packageVulnerabilities({
      registry: "NPM",
      packageName: "express",
    });
    expect(query()).not.toMatch(
      /affectedSeveritySummary|affectedMalwareCount|undecidedBundledAdvisoryCount|versionMatchedBundled/,
    );
  });

  it("decodes the release counts", async () => {
    const served = {
      affectedSeveritySummary: {
        highestScore: 9.8,
        critical: 1,
        high: 0,
        medium: 2,
        low: 0,
        unscored: 1,
      },
      affectedMalwareCount: 1,
      undecidedBundledAdvisoryCount: 36,
      versionMatchedBundledAdvisoryCount: 30,
      versionMatchedBundledSeveritySummary: {
        highestScore: 8.8,
        critical: 0,
        high: 16,
        medium: 11,
        low: 1,
        unscored: 2,
      },
    };
    const { service } = capture(body(served));
    const result = await service.packageSummary({
      registry: "NPM",
      packageName: "express",
    });
    expect(result.security).toMatchObject(served);
  });

  const target = { registry: "NPM", packageName: "express" } as const;
  const required = [
    "affectedSeveritySummary",
    "affectedMalwareCount",
    "undecidedBundledAdvisoryCount",
    "versionMatchedBundledAdvisoryCount",
    "versionMatchedBundledSeveritySummary",
  ];

  it.each(required)("rejects a response without %s", async (field) => {
    for (const view of ["text", "json"] as const) {
      const single = body({ [field]: undefined });
      await expect(
        capture(single).service.packageSummary({ ...target, view }),
      ).rejects.toBeInstanceOf(MalformedPackageIntelligenceResponseError);
      const batch = {
        data: { packageInfoBatch: [{ info: single.data.packageInfo }] },
      };
      await expect(
        capture(batch).service.packageSummaryBatch({ targets: [target], view }),
      ).rejects.toBeInstanceOf(MalformedPackageIntelligenceResponseError);
    }
  });

  it.each(required)(
    "reports a protocol mismatch, without a second request, when the schema lacks %s",
    async (field) => {
      const wire = mock((_url: unknown, _init?: RequestInit) =>
        Promise.resolve(
          jsonResponse({
            errors: [
              {
                message: `Cannot query field "${field}" on type "PackageInfoSecurity"`,
              },
            ],
          }),
        ),
      );
      const service = new PackageIntelligenceServiceImpl(
        ENDPOINT,
        createMockTokenProvider(),
        asFetchFn(wire),
      );
      await expect(
        service.packageSummary({ ...target, view: "text" }),
      ).rejects.toMatchObject({
        message: expect.stringContaining("Backend protocol mismatch"),
      });
      expect(wire).toHaveBeenCalledTimes(1);
    },
  );

  it("keeps each batch row's own counts", async () => {
    const rows = [
      { high: 2, affectedMalwareCount: 0, undecidedBundledAdvisoryCount: 59 },
      { high: 0, affectedMalwareCount: 1, undecidedBundledAdvisoryCount: 0 },
      { high: 7, affectedMalwareCount: 3, undecidedBundledAdvisoryCount: 4 },
    ].map(({ high, ...rest }) => ({
      affectedSeveritySummary: {
        critical: 0,
        high,
        medium: 1,
        low: 0,
        unscored: 0,
      },
      ...rest,
      versionMatchedBundledAdvisoryCount: high,
      versionMatchedBundledSeveritySummary: {
        critical: 0,
        high,
        medium: 0,
        low: 0,
        unscored: 0,
      },
    }));
    const { service } = capture({
      data: {
        packageInfoBatch: rows.map((row) => ({
          info: body(row).data.packageInfo,
        })),
      },
    });
    const items = await service.packageSummaryBatch({
      targets: rows.map(() => target),
      view: "text",
    });
    expect(items).toHaveLength(rows.length);
    for (const [index, row] of rows.entries())
      expect(items[index]).toMatchObject({ info: { security: row } });
  });
});

describe("advisory schema rollout", () => {
  const ENDPOINT = "https://example.com";
  it.each(["overview", "vulnerabilities"])(
    "replays only the rejected %s selection",
    async (mode) => {
      const queries: string[] = [];
      const fetchFn = asFetchFn(async (_url: string, init?: RequestInit) => {
        const { query } = JSON.parse(String(init?.body));
        queries.push(query);
        return queries.length === 1
          ? jsonResponse({
              errors: [
                {
                  message:
                    'Cannot query field "corpusChecks" on type "PackageInfoSecurity".',
                },
              ],
            })
          : jsonResponse(mode === "overview" ? HAPPY_BODY : VULNS_HAPPY_BODY);
      });
      const service = new PackageIntelligenceServiceImpl(
        ENDPOINT,
        createMockTokenProvider(),
        fetchFn,
      );
      const input = { registry: "NPM", packageName: "express" } as const;
      const result =
        mode === "overview"
          ? await service.packageSummary(input)
          : await service.packageVulnerabilities(input);
      expect(result.security).toBeDefined();
      expect(result.security?.corpusChecks).toBeUndefined();
      expect(queries).toHaveLength(2);
      expect(queries[0]).toContain("corpusChecks");
      expect(queries[1]).toBe(
        queries[0]?.replace(/corpusChecks \{[^}]+\}/, ""),
      );
    },
  );
  it.each([
    {
      errors: [
        {
          message:
            'Cannot query field "somethingElse" on type "PackageInfoSecurity".',
        },
      ],
    },
    {
      errors: [
        {
          message:
            'Cannot query field "corpusChecks" on type "PackageInfoSecurity".',
          path: ["packageInfo", "security"],
        },
      ],
    },
    {
      errors: [
        {
          message:
            'Cannot query field "corpusChecks" on type "PackageInfoSecurity".',
        },
        { message: "Other failure" },
      ],
    },
  ])("does not replay resolver or unrelated failures %j", async (body) => {
    const fetchFn = mock(async () => jsonResponse(body));
    const service = new PackageIntelligenceServiceImpl(
      ENDPOINT,
      createMockTokenProvider(),
      asFetchFn(fetchFn),
    );
    await expect(
      service.packageSummary({ registry: "NPM", packageName: "express" }),
    ).rejects.toThrow();
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });
});

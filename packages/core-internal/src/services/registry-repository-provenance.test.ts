import { describe, expect, it } from "bun:test";
import { ClientUpdateRequiredError } from "./client-update-required-error.js";
import { AuthenticationError } from "./githits-service.js";
import {
  MalformedPackageIntelligenceResponseError,
  PackageIntelligenceAccessError,
  PackageIntelligenceBackendError,
  PackageIntelligenceServiceImpl,
  PackageIntelligenceTargetNotFoundError,
} from "./package-intelligence-service.js";
import {
  createMockPackageLifecycle,
  createMockTokenProvider,
} from "./test-helpers.js";

const GOOGLE = {
  id: "maven:google",
  name: "Google Maven",
  url: "https://dl.google.com/dl/android/maven2",
};
const CENTRAL = {
  id: "maven:central",
  name: "Maven Central",
  url: "https://repo1.maven.org/maven2",
};
const PARAMS = {
  registry: "MAVEN" as const,
  packageName: "com.android.installreferrer:installreferrer",
};

interface WireRequest {
  query: string;
  variables: Record<string, unknown>;
}

interface OverviewWireBody {
  data: {
    packageInfo: {
      package: { name: string; registry: string; latestVersion: string };
      advisoryHistory: { total: number };
      selectedVersion: Record<string, unknown> | null;
    };
  };
}

function serviceFor(
  body: unknown,
  requests: WireRequest[] = [],
): PackageIntelligenceServiceImpl {
  const fetchFn = async (
    _url: unknown,
    init?: RequestInit,
  ): Promise<Response> => {
    requests.push(JSON.parse(String(init?.body)) as WireRequest);
    return Response.json(body);
  };
  return new PackageIntelligenceServiceImpl(
    "https://example.invalid",
    createMockTokenProvider(),
    fetchFn as unknown as typeof fetch,
  );
}

function overviewBody(
  repository: unknown = GOOGLE,
  version = "2.2",
): OverviewWireBody {
  return {
    data: {
      packageInfo: {
        package: {
          name: PARAMS.packageName,
          registry: PARAMS.registry,
          latestVersion: "2.2",
        },
        advisoryHistory: { total: 3 },
        selectedVersion: {
          requestedVersion: null,
          isLatest: version === "2.2",
          resolvedVersion: version,
          recentChangelogs: [{ version, body: "Existing notes" }],
          licenseInfo: {
            identifiedExpression: "MIT",
            explanation:
              "A license expression has been identified for the selected release.",
            displayValue: "MIT",
            releaseValue: "MIT",
            kind: "PUBLISHER_DECLARATION",
            status: "expression",
            scope: "RELEASE",
            selectedObservationIndex: null,
            limitations: [],
            sourceEvidence: null,
            repositoryEvidence: null,
            pubScoreEvidence: null,
            publisherEvidence: {
              coverage: "COMPLETE",
              captureStatus: "PRESENT",
              status: "EXPRESSION",
              reason: "PUBLISHER_RELEASE_METADATA",
              controllingIndex: null,
              expression: "MIT",
              displayValue: "MIT",
              observations: [],
              fileReferences: null,
              npmLicensing: null,
              archiveEvidence: null,
            },
          },
          lifecycle: createMockPackageLifecycle(),
          registryRepository: repository,
        },
      },
    },
  };
}

describe("registry repository provenance", () => {
  it.each([GOOGLE, CENTRAL, null])(
    "preserves the descriptor or unknown evidence: %p",
    async (repository) => {
      for (const includeVerboseFields of [false, true]) {
        const requests: WireRequest[] = [];
        const result = await serviceFor(
          overviewBody(repository),
          requests,
        ).packageSummary({ ...PARAMS, includeVerboseFields });
        expect(result.package.registryRepository).toEqual(
          repository ?? undefined,
        );
        expect(result.package.latestVersion).toBe("2.2");
        expect(result.package.license).toBe("MIT");
        expect(result.security?.allVulnerabilityCount).toBe(3);
        expect(result.latestChangelogs?.[0]?.body).toBe("Existing notes");
        expect(requests).toHaveLength(1);
        expect(requests[0]?.variables).toEqual({
          registry: PARAMS.registry,
          name: PARAMS.packageName,
          includeVerboseFields,
        });
        const query = requests[0]?.query ?? "";
        expect(query).toContain(
          "packageInfo(registry: $registry, name: $name, version: $version)",
        );
        const selection =
          query.split("selectedVersion {")[1]?.split("security {")[0] ?? "";
        expect(selection).toContain("requestedVersion resolvedVersion");
        expect(selection).toMatch(
          /registryRepository\s*\{\s*id\s+name\s+url\s*\}/,
        );
        expect(selection).not.toMatch(
          /githubRepository|sourceDetails|contentDigest/,
        );
        expect(query).toContain(
          "affectedVulnerabilityCount unknownVulnerabilityCount",
        );
        expect(query).toContain("recent @include(if: $includeVerboseFields)");
        expect(query).toContain(
          "recentChangelogs(limit: 3) @include(if: $includeVerboseFields)",
        );
        expect(query).not.toContain("quickstart");
      }
    },
  );

  it("attaches provenance to the selected release when the registry pointer differs", async () => {
    const result = await serviceFor(overviewBody(GOOGLE, "2.3")).packageSummary(
      PARAMS,
    );
    expect(result.package.latestVersion).toBe("2.2");
    expect(result.package.version).toBe("2.3");
    expect(result.package.registryRepository).toEqual(GOOGLE);
  });

  it("rejects a reply without a selected release even when a registry pointer exists", async () => {
    const body = overviewBody();
    body.data.packageInfo.selectedVersion = null;
    await expect(
      serviceFor(body).packageSummary(PARAMS),
    ).rejects.toBeInstanceOf(MalformedPackageIntelligenceResponseError);
  });

  it("rejects an incomplete descriptor rather than inventing its fields", async () => {
    await expect(
      serviceFor(
        overviewBody({ id: "maven:google", url: GOOGLE.url }),
      ).packageSummary(PARAMS),
    ).rejects.toBeInstanceOf(MalformedPackageIntelligenceResponseError);
  });

  it("preserves the classified package failure at the overview root", async () => {
    await expect(
      serviceFor({
        data: { packageInfo: null },
        errors: [
          {
            message: "Package not found",
            extensions: { code: "PACKAGE_NOT_FOUND" },
            path: ["packageInfo"],
          },
        ],
      }).packageSummary(PARAMS),
    ).rejects.toBeInstanceOf(PackageIntelligenceTargetNotFoundError);
  });

  it.each([
    ["UNAUTHORIZED", AuthenticationError],
    ["FORBIDDEN", PackageIntelligenceAccessError],
    ["CLIENT_UPDATE_REQUIRED", ClientUpdateRequiredError],
  ] as const)(
    "does not suppress %s on the provenance field",
    async (code, errorClass) => {
      await expect(
        serviceFor({
          ...overviewBody(),
          errors: [
            {
              message: "Access or client failure",
              extensions: { code },
              path: ["packageInfo", "selectedVersion", "registryRepository"],
            },
          ],
        }).packageSummary(PARAMS),
      ).rejects.toBeInstanceOf(errorClass);
    },
  );

  it("preserves pathless errors", async () => {
    await expect(
      serviceFor({
        ...overviewBody(),
        errors: [
          { message: "Request failed", extensions: { code: "UPSTREAM_ERROR" } },
        ],
      }).packageSummary(PARAMS),
    ).rejects.toBeInstanceOf(PackageIntelligenceBackendError);
  });

  for (const method of [
    "packageVulnerabilities",
    "packageDependencies",
    "packageUpgradeDependencyProbe",
  ] as const) {
    it.each([GOOGLE, CENTRAL, null])(
      `${method} selects and retains shared identity provenance: %p`,
      async (repository) => {
        const requests: WireRequest[] = [];
        const root =
          method === "packageVulnerabilities" ? method : "packageDependencies";
        const result = await serviceFor(
          {
            data: {
              [root]: {
                package: {
                  name: PARAMS.packageName,
                  registry: PARAMS.registry,
                  version: "2.2",
                  registryRepository: repository,
                },
              },
            },
          },
          requests,
        )[method]({ ...PARAMS, version: "2.2" });
        expect(result.package.registryRepository).toEqual(
          repository ?? undefined,
        );
        expect(requests[0]?.query).toMatch(
          /registryRepository\s*\{\s*id\s+name\s+url\s*\}/,
        );
        expect(requests[0]?.variables.version).toBe("2.2");
      },
    );
  }
});

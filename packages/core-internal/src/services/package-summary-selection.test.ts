import { describe, expect, it, mock } from "bun:test";
import {
  PackageIntelligenceServiceImpl,
  PackageIntelligenceVersionNotFoundError,
} from "./package-intelligence-service.js";
import {
  createMockPackageLifecycle,
  createMockTokenProvider,
} from "./test-helpers.js";

describe("package summary release selection", () => {
  it.each([
    ["NPM", "path-is-absolute", "1.0.1", "2.0.0", "DEPRECATED"],
    [
      "NUGET",
      "preview",
      "1.27.0-preview.1",
      "1.27.0-preview.1",
      "PRERELEASE_EXCLUDED",
    ],
    ["PYPI", "example", "1.9.3", "2.0.0", "YANKED"],
    ["NPM", "ordinary", "1.0.0", "1.0.0", null],
    ["NPM", "no-pointer", "1.0.0", null, null],
  ] as const)(
    "preserves %s:%s selection %s independently of pointer %s",
    async (registry, name, version, latestVersion, reason) => {
      for (const includeVerboseFields of [false, true]) {
        const requests: Array<{
          query: string;
          variables: Record<string, unknown>;
        }> = [];
        const difference =
          reason && latestVersion ? { version: latestVersion, reason } : null;
        const fetchFn: typeof fetch = (async (
          _url: unknown,
          init?: RequestInit,
        ): Promise<Response> => {
          requests.push(JSON.parse(String(init?.body)));
          return Response.json({
            data: {
              packageInfo: {
                package: {
                  name,
                  registry,
                  ...(includeVerboseFields
                    ? {
                        latestVersion,
                        latestVersionPublishedAt: "2025-03-04T00:00:00Z",
                      }
                    : {}),
                },
                advisoryHistory: { total: 2 },
                selectedVersion: {
                  requestedVersion: null,
                  isLatest: version === latestVersion,
                  resolvedVersion: version,
                  publishedAt: "2024-01-02T00:00:00Z",
                  registryLatestDifference: difference,
                  lifecycle: createMockPackageLifecycle(),
                  registryRepository: {
                    id: "registry",
                    name: "Registry",
                    url: "https://example.test",
                  },
                },
              },
            },
          });
        }) as typeof fetch;
        const summary = await new PackageIntelligenceServiceImpl(
          "https://example.test",
          createMockTokenProvider(),
          fetchFn,
        ).packageSummary({ registry, packageName: name, includeVerboseFields });
        expect(summary.package.version).toBe(version);
        expect(summary.package.latestVersion).toBe(
          includeVerboseFields ? (latestVersion ?? undefined) : undefined,
        );
        expect(summary.package.isLatest).toBe(version === latestVersion);
        expect(summary.package.publishedAt).toBe("2024-01-02T00:00:00Z");
        expect(summary.package.registryLatestDifference).toEqual(
          difference ?? undefined,
        );
        expect(summary.package.registryRepository?.id).toBe("registry");
        expect(summary.security?.allVulnerabilityCount).toBe(2);
        expect(summary.requestedVersion).toBeUndefined();
        expect(requests).toHaveLength(1);
        const request = requests[0]!;
        expect(request.variables).toEqual({
          registry,
          name,
          includeVerboseFields,
        });
        const identity =
          request.query.split("package {")[1]?.split("githubRepository")[0] ??
          "";
        expect(request.query).toMatch(
          /selectedVersion\s*\{\s*requestedVersion\s+resolvedVersion\s+isLatest\s+publishedAt/,
        );
        expect(request.query).toContain(
          "registryLatestDifference { version reason }",
        );
        expect(identity).toContain(
          "latestVersion @include(if: $includeVerboseFields)",
        );
        expect(identity).toContain(
          "latestVersionPublishedAt @include(if: $includeVerboseFields)",
        );
        expect(request.query).toContain(
          "recentChangelogs(limit: 3) @include(if: $includeVerboseFields)",
        );
        expect(request.query).not.toContain("quickstart");
      }
    },
  );

  it.each([
    ["express", "4.21.2", "4.21.2", false, true],
    ["express", "4", "4.22.3", true, true],
    ["@types/node", "22.0.0", "22.0.0", true, false],
  ] as const)(
    "projects npm:%s@%s to the selected release %s",
    async (name, version, resolvedVersion, includeVerboseFields, hasChangelog) => {
      const requests: Array<{
        query: string;
        variables: Record<string, unknown>;
      }> = [];
      const fetchFn = mock(
        async (_url: unknown, init?: RequestInit): Promise<Response> => {
          requests.push(JSON.parse(String(init?.body)));
          return Response.json({
            data: {
              packageInfo: {
                package: { name, registry: "NPM", latestVersion: "99.0.0" },
                advisoryHistory: { total: 5 },
                selectedVersion: {
                  requestedVersion: version,
                  isLatest: false,
                  resolvedVersion,
                  ...(includeVerboseFields
                    ? {
                        changelog: {
                          hasChangelog,
                          entry: {
                            ...(hasChangelog
                              ? { body: "# Selected release changes" }
                              : {}),
                          },
                        },
                      }
                    : {}),
                },
              },
            },
          });
        },
      );
      const result = await new PackageIntelligenceServiceImpl(
        "https://example.test",
        createMockTokenProvider(),
        fetchFn as unknown as typeof fetch,
      ).packageSummary({
        registry: "NPM",
        packageName: name,
        version,
        includeVerboseFields,
      });

      expect(result.requestedVersion).toBe(version);
      expect(result.package.version).toBe(resolvedVersion);
      expect(result.package.latestVersion).toBe("99.0.0");
      expect(result.security?.allVulnerabilityCount).toBe(5);
      expect(result.latestChangelogs).toBeUndefined();
      expect(result.selectedChangelog).toEqual(
        includeVerboseFields
          ? {
              hasChangelog,
              entry: {
                version: resolvedVersion,
                ...(hasChangelog ? { body: "# Selected release changes" } : {}),
              },
            }
          : undefined,
      );
      expect(requests).toHaveLength(1);
      const request = requests[0]!;
      expect(request.variables).toEqual({
        registry: "NPM",
        name,
        version,
        includeVerboseFields,
      });
      expect(request.query).toContain(
        "changelog @include(if: $includeVerboseFields)",
      );
      expect(request.query).not.toContain("recentChangelogs");
      expect(request.query).toMatch(
        /\blatestVersion\s+latestVersionPublishedAt @include/,
      );
      // Licensing originals legitimately select statements; changelog breadth
      // must still stay on the existing exact entry projection.
      const changelogSelection = request.query.match(
        /changelog @include\(if: \$includeVerboseFields\) \{[^}]*\}/,
      )?.[0];
      expect(changelogSelection).toBeDefined();
      expect(changelogSelection).not.toMatch(/\b(htmlUrl|statements)\b/);
    },
  );

  it("decodes a root version miss with suggestions", async () => {
    const fetchFn = mock(async () =>
      Response.json({
        data: { packageInfo: null },
        errors: [
          {
            message: "The registry does not publish that release.",
            path: ["packageInfo"],
            extensions: {
              code: "VERSION_NOT_FOUND",
              package: "npm:express",
              requested_version: "9999.0.0",
              latest_version: "5.3.0",
              available_package_versions: ["5.3.0", "5.2.1"],
            },
          },
        ],
      }),
    );
    const error = await new PackageIntelligenceServiceImpl(
      "https://example.test",
      createMockTokenProvider(),
      fetchFn as unknown as typeof fetch,
    )
      .packageSummary({
        registry: "NPM",
        packageName: "express",
        version: "9999.0.0",
      })
      .catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(PackageIntelligenceVersionNotFoundError);
    expect(error).toMatchObject({
      packageName: "npm:express",
      requestedVersion: "9999.0.0",
      availableVersions: ["5.3.0", "5.2.1"],
      recovery: { latestVersion: "5.3.0" },
    });
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });
});

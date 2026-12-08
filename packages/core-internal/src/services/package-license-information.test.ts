import { describe, expect, it, mock } from "bun:test";
import {
  MalformedPackageIntelligenceResponseError,
  PackageIntelligenceServiceImpl,
} from "./package-intelligence-service.js";
import {
  type NpmLicenseCapture,
  normalisePackageOverviewLicenseInfo,
  PACKAGE_LICENSE_INFORMATION_SELECTION,
  type PackageOverviewLicenseInfo,
  packageLicenseCompactInformationSchema,
  packageLicenseInformationSchema,
} from "./package-license-information.js";
import { createMockTokenProvider } from "./test-helpers.js";

const checkedAt = "2026-12-04T18:20:30.123456Z";
const commitSha = "0123456789abcdef0123456789abcdef01234567";
const sha256 = "0123456789abcdef".repeat(4);

function readTarget() {
  return {
    target: `github:example/project@${commitSha}`,
    path: "LICENSE:1-4",
    selector: null,
    startLine: null,
    endLine: null,
  };
}

function compactInformation() {
  return {
    identifiedExpression: null,
    displayValue: "Original terms α\nsecond line",
    releaseValue: null,
    kind: "PUBLISHER_DECLARATION",
    scope: null,
    status: "unrecognized",
    explanation: "Retained terms do not identify the selected release.",
  };
}

function fileReferences() {
  return {
    source: "pypi_metadata",
    scope: "RELEASE",
    captureStatus: "present",
    coverage: "complete",
    version: "1.0.0",
    manifestPath: null,
    metadataUrl: "https://pypi.org/pypi/example/1.0.0/json",
    references: [
      {
        role: "license_file",
        field: "license_files",
        readStatus: "not_read",
        value: "LICENSE",
        valueOmissionReason: null,
      },
    ],
  };
}

function npmLicensing() {
  return {
    source: "npm_manifest",
    scope: "RELEASE",
    captureStatus: "present",
    manifestPath: "package.json",
    original: {
      license: [null, "mit", { unrecognized: [0, false, "", "α"] }],
      licenses: [{ type: "Opaque terms", url: null }],
    },
    references: [
      {
        pointer: "/licenses/0/url",
        url: null,
        omissionReason: "unavailable",
        readStatus: "not_read",
      },
    ],
  };
}

/** Small synthetic shape exercises distinct retained channels, not a live corpus. */
function fullInformation() {
  const declaringPom = {
    groupId: "example",
    artifactId: "library",
    version: "1.0.0",
    repositoryId: "maven:central",
    section: "licenses",
    index: 0,
  };
  const mavenValues = {
    name: "Opaque terms",
    url: null,
    distribution: "",
    comments: "α\nβ",
  };
  const diagnostic = { code: "unresolved_value", field: "url", declaringPom };
  return {
    ...compactInformation(),
    selectedObservationIndex: 0,
    limitations: [
      {
        code: "FUTURE_LIMIT",
        source: "FUTURE_CHANNEL",
        message: "A new backend explanation.",
      },
    ],
    publisherEvidence: {
      coverage: "COMPLETE",
      captureStatus: "PRESENT",
      status: "UNRECOGNIZED",
      reason: "PUBLISHER_RELEASE_METADATA",
      controllingIndex: 0,
      expression: null,
      displayValue: "Original terms",
      fileReferences: fileReferences(),
      npmLicensing: npmLicensing(),
      observations: [
        {
          relationship: "CONTROLLING",
          observation: {
            source: "maven_pom",
            scope: "RELEASE",
            field: "licenses",
            version: "1.0.0",
            statements: ["Opaque terms", "Opaque terms", ""],
            relation: "UNSPECIFIED",
            status: "PRESENT",
            mavenLicenses: {
              complete: false,
              entries: [
                {
                  original: mavenValues,
                  resolved: mavenValues,
                  declaringPom,
                  diagnostics: [diagnostic],
                },
              ],
              diagnostics: [{ ...diagnostic, declaringPom: null }],
            },
          },
          interpretation: {
            syntax: "spdx",
            status: "UNRECOGNIZED",
            expression: null,
            interpretationMethods: [],
            issues: [
              { code: "unknown_identifier", offset: 0, identifier: "Opaque" },
            ],
          },
        },
      ],
      archiveEvidence: {
        archiveUrl: "https://repo.hex.pm/tarballs/example-1.0.0.tar",
        metadataPath: "metadata.config",
        sha256: null,
        checksumMatches: false,
        checkedAt: null,
        lastAttemptAt: checkedAt,
        lastAttemptStatus: "unavailable",
      },
    },
    repositoryEvidence: {
      registry: "NPM",
      name: "example",
      version: "1.0.0",
      repositoryUrl: "https://github.com/example/project",
      commitSha,
      mode: "git",
      contractRevision: 7,
      currentContract: true,
      nativeManifestVersion: 30,
      status: "unclassified",
      checkedAt,
      lastAttemptAt: checkedAt,
      lastAttemptStatus: "analysis_limit",
      root: "",
      basis: "native_manifest",
      artifactVerification: "not_checked",
      conclusion: {
        expression: "MIT",
        method: "license_text_match",
        statementPath: null,
        readTarget: readTarget(),
        qualifications: [
          {
            kind: "contribution_licensing",
            expression: "MIT",
            scopeDescription: null,
          },
        ],
      },
      manifests: [
        {
          path: "package.json",
          name: "example",
          nativeName: "example",
          version: "1.0.0",
          readTarget: { ...readTarget(), path: "package.json" },
          fileReferences: fileReferences(),
          originals: [
            {
              field: "license-file",
              authoredState: null,
              declaringPath: "Cargo.toml",
              declaringField: "workspace.package.license-file",
              declaringReadTarget: {
                ...readTarget(),
                path: "Cargo.toml",
                selector: "workspace.package",
                startLine: 1,
                endLine: 4,
              },
              valueOmissionReason: null,
              path: "package.json",
              state: "native_value",
              values: ["LICENSE", "LICENSE", ""],
              readTarget: readTarget(),
              npmLicensing: npmLicensing(),
            },
          ],
        },
      ],
      files: [
        {
          path: "LICENSE",
          sha256,
          license: null,
          method: "license_text_match",
          completeText: true,
          sourceUrl: null,
          readTarget: readTarget(),
        },
      ],
      fileSelection: {
        status: "scope_blocked",
        blockers: [{ path: "LICENSE", kind: "symlink" }],
        incompleteReads: [
          {
            path: "COPYING",
            readStatus: "analysis_limit",
            sourceUrl: `https://github.com/example/project/blob/${commitSha}/COPYING`,
            readTarget: { ...readTarget(), path: "COPYING" },
          },
        ],
      },
    },
    sourceEvidence: {
      provider: "pkg_go_dev",
      method: "licensecheck",
      url: "https://pkg.go.dev/example?licenses=true",
      checkedAt,
      status: "ambiguous",
      files: [{ path: "LICENSE", detectedLicenses: ["MIT", "", "MIT"] }],
    },
    pubScoreEvidence: {
      provider: "pub_dev",
      method: "score_tags",
      name: "example",
      url: "https://pub.dev/api/packages/example/score",
      scope: "PACKAGE",
      checkedAt,
      status: "classified",
      tags: ["license:mit", "license:osi-approved"],
      identifiers: ["MIT"],
      lastAttemptAt: checkedAt,
      lastAttemptStatus: "unavailable",
    },
  };
}

describe("selected-release licensing wire contract", () => {
  it("keeps compact null identification distinct from a legacy DTO", () => {
    const raw = {
      ...compactInformation(),
      displayValue: null,
      kind: "UNKNOWN_ORIGIN",
      scope: null,
    };
    const parsed = packageLicenseCompactInformationSchema.parse(raw);
    const result = normalisePackageOverviewLicenseInfo(parsed);
    expect(result.identifiedExpression).toBeNull();
    expect(result.explanation).toBe(raw.explanation);
    expect(result.displayValue).toBeUndefined();
    expect(result.releaseValue).toBeUndefined();
    expect(result.scope).toBeUndefined();
    expect(result).not.toHaveProperty("publisherEvidence");
    const legacy: PackageOverviewLicenseInfo = { displayValue: "mit" };
    expect(legacy).not.toHaveProperty("identifiedExpression");
  });

  it("retains every original, unknown limitation, locator, hash and selection outcome", () => {
    const raw = fullInformation();
    const result = normalisePackageOverviewLicenseInfo(
      packageLicenseInformationSchema.parse(raw),
    );
    expect(result).toEqual({
      ...raw,
      releaseValue: undefined,
      scope: undefined,
    });
    expect(result.repositoryEvidence?.root).toBe("");
    expect(result.repositoryEvidence?.commitSha).toBe(commitSha);
    expect(result.repositoryEvidence?.files[0]?.sha256).toBe(sha256);
    expect(result.repositoryEvidence?.files[0]?.readTarget).toEqual(
      readTarget(),
    );
    expect(result.selectedObservationIndex).toBe(0);
    expect(result.publisherEvidence?.npmLicensing?.original).toEqual(
      raw.publisherEvidence.npmLicensing.original,
    );
    expect(result.limitations).toEqual(raw.limitations);
    expect(result.sourceEvidence?.files[0]?.detectedLicenses).toEqual([
      "MIT",
      "",
      "MIT",
    ]);
  });

  it("retains historical null selection and completed empty capture without inventing a cause", () => {
    const raw = {
      ...fullInformation(),
      repositoryEvidence: {
        ...fullInformation().repositoryEvidence,
        files: [],
        conclusion: null,
        fileSelection: null,
      },
    };
    const result = packageLicenseInformationSchema.parse(raw);
    expect(result.repositoryEvidence?.fileSelection).toBeNull();
    expect(result.repositoryEvidence?.files).toEqual([]);
    expect(result.repositoryEvidence?.conclusion).toBeNull();
  });

  it.each(["code", "source", "message"] as const)(
    "requires string limitation %s without closing its vocabulary",
    (field) => {
      for (const value of [undefined, null, 3]) {
        const raw = fullInformation();
        Object.assign(raw.limitations[0]!, { [field]: value });
        expect(packageLicenseInformationSchema.safeParse(raw).success).toBe(
          false,
        );
      }
    },
  );

  it("requires all five raw locator fields and complete detailed evidence", () => {
    const raw = fullInformation();
    const locator: Record<string, unknown> =
      raw.repositoryEvidence.files[0]!.readTarget;
    delete locator.selector;
    expect(packageLicenseInformationSchema.safeParse(raw).success).toBe(false);
    expect(
      packageLicenseInformationSchema.safeParse(compactInformation()).success,
    ).toBe(false);
  });

  it.each(["identifiedExpression", "explanation"] as const)(
    "requires the selected compact %s field",
    (field) => {
      const raw: Record<string, unknown> = compactInformation();
      delete raw[field];
      expect(
        packageLicenseCompactInformationSchema.safeParse(raw).success,
      ).toBe(false);
      raw[field] = 4;
      expect(
        packageLicenseCompactInformationSchema.safeParse(raw).success,
      ).toBe(false);
    },
  );

  const nativeOriginals: Array<NpmLicenseCapture["original"]> = [
    null,
    0,
    false,
    "",
    ["MIT", null, "MIT"],
  ];
  it.each(nativeOriginals)(
    "retains native JSON original shape %j",
    (original) => {
      const raw = fullInformation();
      const native = { ...raw.publisherEvidence.npmLicensing, original };
      const result = packageLicenseInformationSchema.parse({
        ...raw,
        publisherEvidence: { ...raw.publisherEvidence, npmLicensing: native },
      });
      expect(result.publisherEvidence.npmLicensing?.original).toEqual(original);
    },
  );

  it("omits evidence and index from the compact selection while bounding detailed fields", () => {
    const [compact, detail] = PACKAGE_LICENSE_INFORMATION_SELECTION.split(
      "... @include(if: $includeVerboseFields)",
    );
    expect(compact?.trim().split(/\s+/)).toEqual([
      "identifiedExpression",
      "displayValue",
      "releaseValue",
      "kind",
      "scope",
      "status",
      "explanation",
    ]);
    expect(detail).toContain("selectedObservationIndex");
    const flat = detail?.replace(/\s+/g, " ");
    expect(flat).toContain(
      "fileSelection { status blockers { path kind } incompleteReads { path readStatus sourceUrl readTarget { target path selector startLine endLine } } }",
    );
    expect(flat).toContain("limitations { code source message }");
    expect(flat).toContain(
      "original references { pointer url omissionReason readStatus }",
    );
  });
});

describe("overview licensing retention through the actual service", () => {
  it.each([false, true])(
    "keeps selected identity and lossless licensing in detail=%s with one request",
    async (detail) => {
      const license = detail ? fullInformation() : compactInformation();
      const requests: Array<{
        query: string;
        variables: Record<string, unknown>;
      }> = [];
      const fetchFn = mock(async (_url: unknown, init?: RequestInit) => {
        requests.push(JSON.parse(String(init?.body)));
        return Response.json({
          data: {
            packageInfo: {
              package: {
                registry: "NPM",
                name: "example",
                latestVersion: "2.0.0",
              },
              selectedVersion: {
                requestedVersion: "1",
                resolvedVersion: "1.0.0",
                isLatest: false,
                licenseInfo: license,
              },
              advisoryHistory: { total: 0 },
            },
          },
        });
      });
      const result = await new PackageIntelligenceServiceImpl(
        "https://example.test",
        createMockTokenProvider(),
        fetchFn as unknown as typeof fetch,
      ).packageSummary({
        registry: "NPM",
        packageName: "example",
        version: "1",
        includeVerboseFields: detail,
      });
      expect(result.package.licenseInfo).toEqual(
        normalisePackageOverviewLicenseInfo(
          detail
            ? packageLicenseInformationSchema.parse(license)
            : packageLicenseCompactInformationSchema.parse(license),
        ),
      );
      expect(result.requestedVersion).toBe("1");
      expect(result.package.version).toBe("1.0.0");
      expect(result.package.latestVersion).toBe("2.0.0");
      expect(result.package.isLatest).toBe(false);
      expect(requests).toHaveLength(1);
      expect(requests[0]?.variables).toEqual({
        registry: "NPM",
        name: "example",
        version: "1",
        includeVerboseFields: detail,
      });
      expect(requests[0]?.query.match(/\bpackageInfo\(/g)).toHaveLength(1);
      expect(requests[0]?.query).not.toContain("packageSummary(");
    },
  );

  it("maps malformed rich licensing to the existing protocol error", async () => {
    const raw = fullInformation();
    Object.assign(raw.limitations[0]!, { message: 9 });
    const fetchFn = mock(async () =>
      Response.json({
        data: {
          packageInfo: {
            package: { registry: "NPM", name: "example" },
            selectedVersion: {
              requestedVersion: null,
              resolvedVersion: "1.0.0",
              isLatest: true,
              licenseInfo: raw,
            },
          },
        },
      }),
    );
    const service = new PackageIntelligenceServiceImpl(
      "https://example.test",
      createMockTokenProvider(),
      fetchFn as unknown as typeof fetch,
    );
    await expect(
      service.packageSummary({ registry: "NPM", packageName: "example" }),
    ).rejects.toBeInstanceOf(MalformedPackageIntelligenceResponseError);
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });
});

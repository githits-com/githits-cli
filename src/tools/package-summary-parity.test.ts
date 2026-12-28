// PARITY TEST — enforces rule IDs from docs/implementation/mcp-cli-parity.md:
//   PARITY-JSON-KEYS       CLI --json output and MCP text payload parse to
//                          deepEqual JSON objects for equivalent inputs.
//   PARITY-ERROR-ENVELOPE  Both surfaces emit { error, code, retryable, details? }
//                          on every error path; MCP error text is always valid
//                          JSON.
//
// Assertion policy:
//   - Success fixtures + service-sourced error fixtures → `toEqual`.
//     Both surfaces route through the same classifier / envelope builder,
//     so envelopes are byte-identical.
//   - INVALID_ARGUMENT fixture (missing package name) → `toEqual`.
//     Both surfaces reject the same `npm:` input through `parsePackageSpec`,
//     then share the request builder.
//
// Rule IDs are stable; changes to either this test or the parity doc
// are coordinated.

import { describe, expect, it, mock, spyOn } from "bun:test";
import type {
  PackageIntelligenceService,
  PackageSummary,
} from "@githits/core-internal";
import {
  PackageIntelligenceBackendError,
  PackageIntelligenceServiceImpl,
  PackageIntelligenceTargetNotFoundError,
  PackageIntelligenceVersionNotFoundError,
} from "@githits/core-internal";
import {
  type PkgInfoCommandDependencies,
  pkgInfoAction,
} from "../commands/pkg/info.js";
import {
  createMockPackageIntelligenceService,
  createMockTokenProvider,
  defaultPackageSummary,
} from "../services/test-helpers.js";
import {
  createParityMcpTool,
  isProcessExitSentinel,
} from "./parity-test-helpers.js";

function cliDeps(
  overrides: Partial<PkgInfoCommandDependencies> = {},
): PkgInfoCommandDependencies {
  return {
    packageIntelligenceService: createMockPackageIntelligenceService(),
    codeNavigationUrl: "https://pkgseer.dev",
    hasValidToken: true,
    mcpUrl: "https://mcp.example.com",
    ...overrides,
  };
}

function parseOverview(text: string): unknown {
  const payload = JSON.parse(text);
  return payload.results?.[0]?.info ?? payload.results?.[0] ?? payload;
}

async function cliJson(
  spec: string,
  deps: PkgInfoCommandDependencies = cliDeps(),
): Promise<unknown> {
  const previous = process.exitCode;
  const logSpy = spyOn(console, "log").mockImplementation(() => {});
  const errSpy = spyOn(console, "error").mockImplementation(() => {});
  const exitSpy = spyOn(process, "exit").mockImplementation(() => {
    throw new Error("process.exit");
  });
  try {
    try {
      await pkgInfoAction(spec, { json: true }, deps);
    } catch (error) {
      if (!isProcessExitSentinel(error)) throw error;
    }
    const fromLog = logSpy.mock.calls[0]?.[0] as string | undefined;
    const fromErr = errSpy.mock.calls[0]?.[0] as string | undefined;
    const raw = fromLog ?? fromErr;
    return raw ? parseOverview(raw) : undefined;
  } finally {
    process.exitCode = previous ?? 0;
    logSpy.mockRestore();
    errSpy.mockRestore();
    exitSpy.mockRestore();
  }
}

async function mcpJson(
  args: { target: string },
  packageSummaryMock?: () => Promise<unknown>,
): Promise<{ json: unknown; isError: boolean | undefined }> {
  const service = createMockPackageIntelligenceService(
    packageSummaryMock ? { packageSummary: packageSummaryMock as never } : {},
  );
  const tool = createParityMcpTool("pkg_info", {
    packageIntelligenceService: service,
  });
  const result = await tool.handler({ ...args, format: "json" }, {});
  const text = result.content[0]?.text ?? "";
  return {
    json: parseOverview(text),
    isError: result.isError,
  };
}

/** Each surface names its own command for the vulnerability report. */
function sameReport(text: string): string {
  return text
    .replace(/githits pkg vulns '([^']+)'/g, "REPORT $1")
    .replace(/pkg_vulns target="([^"]+)"/g, "REPORT $1")
    .replace(/--verbose|verbose=true/g, "VERBOSE");
}

describe("package_summary parity", () => {
  it.each(["NOT_FOUND", "REPLACED", "A_FUTURE_STATUS"])(
    "keeps repository availability %s identical in CLI/MCP JSON",
    async (availability) => {
      const facts = {
        observedAt: "2026-10-07T10:50:23.206841Z",
        availability,
        availabilityCheckedAt: "2026-12-26T02:03:57.975680Z",
      };
      const summary = structuredClone(defaultPackageSummary);
      Object.assign(summary.package.githubRepository ?? {}, facts);
      const packageSummary = mock(() => Promise.resolve(summary));
      const service = createMockPackageIntelligenceService({ packageSummary });
      const cli = await cliJson(
        "npm:express",
        cliDeps({ packageIntelligenceService: service }),
      );
      const { json } = await mcpJson({ target: "npm:express" }, packageSummary);
      expect(cli).toEqual(json);
      expect(json).toMatchObject({ github: facts });
    },
  );

  it.each([
    ["positive", 12_345],
    ["zero", 0],
    ["unknown", undefined],
  ] as const)(
    "Pub preserves native-case identity and %s monthly counts in CLI/MCP JSON",
    async (_label, downloadsLastMonth) => {
      const packageName = "CaseSensitivePubPackage";
      const summary = structuredClone(defaultPackageSummary);
      summary.package.name = packageName;
      summary.package.registry = "PUB";
      summary.package.downloadsLastMonth = downloadsLastMonth;
      const packageSummary = mock(
        (
          _params?: Parameters<PackageIntelligenceService["packageSummary"]>[0],
        ) => Promise.resolve(summary),
      );
      const service = createMockPackageIntelligenceService({
        packageSummary: packageSummary as never,
      });

      const cli = await cliJson(
        `pub:${packageName}`,
        cliDeps({ packageIntelligenceService: service }),
      );
      const { json, isError } = await mcpJson(
        { target: `pub:${packageName}` },
        packageSummary as never,
      );

      expect(isError).toBeUndefined();
      expect(packageSummary).toHaveBeenCalledTimes(2);
      expect(packageSummary.mock.calls).toEqual([
        [
          {
            registry: "PUB",
            packageName,
            includeVerboseFields: true,
            compactJson: true,
            view: "json",
          },
        ],
        [
          {
            registry: "PUB",
            packageName,
            includeVerboseFields: true,
            compactJson: true,
            view: "json",
          },
        ],
      ]);
      expect(cli).toEqual(json);
      expect(cli).toMatchObject({
        registry: "pub",
        name: packageName,
      });
      const cliDownloads = (cli as Record<string, unknown>).downloads as Record<
        string,
        unknown
      >;
      const mcpDownloads = (json as Record<string, unknown>)
        .downloads as Record<string, unknown>;
      expect(cliDownloads.lastMonth).toBe(downloadsLastMonth);
      expect(mcpDownloads.lastMonth).toBe(downloadsLastMonth);
      expect(Object.hasOwn(cliDownloads, "lastMonth")).toBe(
        downloadsLastMonth !== undefined,
      );
      expect(Object.hasOwn(mcpDownloads, "lastMonth")).toBe(
        downloadsLastMonth !== undefined,
      );
    },
  );

  it("Pub formatter distinguishes zero from unknown monthly counts", async () => {
    const packageName = "CaseSensitivePubPackage";
    const zeroSummary = structuredClone(defaultPackageSummary);
    zeroSummary.package.name = packageName;
    zeroSummary.package.registry = "PUB";
    zeroSummary.package.downloadsLastMonth = 0;
    const unknownSummary = structuredClone(zeroSummary);
    unknownSummary.package.downloadsLastMonth = undefined;
    const zeroService = createMockPackageIntelligenceService({
      packageSummary: mock(() => Promise.resolve(zeroSummary)) as never,
    });
    const unknownService = createMockPackageIntelligenceService({
      packageSummary: mock(() => Promise.resolve(unknownSummary)) as never,
    });

    const zeroWrites: string[] = [];
    const zeroWriteSpy = spyOn(process.stdout, "write").mockImplementation(((
      chunk: string | Uint8Array,
    ) => {
      zeroWrites.push(
        typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk),
      );
      return true;
    }) as typeof process.stdout.write);
    try {
      await pkgInfoAction(
        `pub:${packageName}`,
        {},
        cliDeps({ packageIntelligenceService: zeroService }),
      );
    } finally {
      zeroWriteSpy.mockRestore();
    }

    const unknownWrites: string[] = [];
    const unknownWriteSpy = spyOn(process.stdout, "write").mockImplementation(((
      chunk: string | Uint8Array,
    ) => {
      unknownWrites.push(
        typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk),
      );
      return true;
    }) as typeof process.stdout.write);
    try {
      await pkgInfoAction(
        `pub:${packageName}`,
        {},
        cliDeps({ packageIntelligenceService: unknownService }),
      );
    } finally {
      unknownWriteSpy.mockRestore();
    }

    const zeroMcpTool = createParityMcpTool("pkg_info", {
      packageIntelligenceService: zeroService,
    });
    const zeroMcpResult = await zeroMcpTool.handler(
      { target: `pub:${packageName}`, format: "text" },
      {},
    );
    const unknownMcpTool = createParityMcpTool("pkg_info", {
      packageIntelligenceService: unknownService,
    });
    const unknownMcpResult = await unknownMcpTool.handler(
      { target: `pub:${packageName}`, format: "text" },
      {},
    );

    for (const text of [
      zeroWrites.join(""),
      zeroMcpResult.content[0]?.text ?? "",
    ]) {
      expect(text).toMatch(/Downloads\s+0 \/ month/);
    }
    for (const text of [
      unknownWrites.join(""),
      unknownMcpResult.content[0]?.text ?? "",
    ]) {
      expect(text).not.toMatch(/Downloads\s+.*\/ month/);
    }
  });

  it("PARITY-JSON-KEYS: happy path CLI === MCP", async () => {
    const packageSummary = mock(
      (_params?: Parameters<PackageIntelligenceService["packageSummary"]>[0]) =>
        Promise.resolve(defaultPackageSummary),
    );
    const service = createMockPackageIntelligenceService({
      packageSummary: packageSummary as never,
    });
    const cli = await cliJson(
      "npm:express",
      cliDeps({ packageIntelligenceService: service }),
    );
    const { json, isError } = await mcpJson(
      { target: "npm:express" },
      packageSummary as never,
    );
    expect(isError).toBeUndefined();
    expect(packageSummary).toHaveBeenCalledTimes(2);
    expect(packageSummary.mock.calls).toEqual([
      [
        {
          registry: "NPM",
          packageName: "express",
          includeVerboseFields: true,
          compactJson: true,
          view: "json",
        },
      ],
      [
        {
          registry: "NPM",
          packageName: "express",
          includeVerboseFields: true,
          compactJson: true,
          view: "json",
        },
      ],
    ]);
    expect(cli).toEqual(json);
    expect((cli as Record<string, unknown>).versionCount).toBe(214);
    expect(
      ((cli as Record<string, unknown>).downloads as Record<string, unknown>)
        .refreshedAt,
    ).toBe("2024-06-15");
    expect((cli as Record<string, unknown>).advisoryHistory).toMatchObject({
      total: 5,
    });
  });

  it("PARITY-JSON-KEYS: minimal-fields success CLI === MCP", async () => {
    const minimal = {
      package: {
        name: "obscure",
        latestVersion: "0.0.1",
      },
    };
    const packageSummary = mock(() => Promise.resolve(minimal));
    const service = createMockPackageIntelligenceService({
      packageSummary: packageSummary as never,
    });

    const cli = await cliJson(
      "npm:obscure",
      cliDeps({ packageIntelligenceService: service }),
    );
    const { json } = await mcpJson(
      { target: "npm:obscure" },
      packageSummary as never,
    );

    expect(cli).toEqual(json);
    expect(cli).not.toHaveProperty("advisoryHistory");
  });

  it("PARITY-ERROR-ENVELOPE: NOT_FOUND CLI === MCP", async () => {
    const error = new PackageIntelligenceTargetNotFoundError(
      "Package 'npm:ghost' not found.",
    );
    const packageSummary = mock(() => Promise.reject(error));
    const service = createMockPackageIntelligenceService({
      packageSummary: packageSummary as never,
    });

    const cli = await cliJson(
      "npm:ghost",
      cliDeps({ packageIntelligenceService: service }),
    );
    const { json, isError } = await mcpJson(
      { target: "npm:ghost" },
      packageSummary as never,
    );

    expect(isError).toBe(true);
    expect(cli).toEqual(json);
    expect(cli).toEqual({
      error: "Package 'npm:ghost' not found.",
      target: "npm:ghost",
      code: "NOT_FOUND",
      retryable: false,
    });
  });

  it("PARITY-ERROR-ENVELOPE: BACKEND_ERROR CLI === MCP", async () => {
    const error = new PackageIntelligenceBackendError(
      "upstream timed out",
      504,
      "TIMEOUT",
    );
    const packageSummary = mock(() => Promise.reject(error));
    const service = createMockPackageIntelligenceService({
      packageSummary: packageSummary as never,
    });

    const cli = await cliJson(
      "npm:express",
      cliDeps({ packageIntelligenceService: service }),
    );
    const { json, isError } = await mcpJson(
      { target: "npm:express" },
      packageSummary as never,
    );

    expect(isError).toBe(true);
    expect(cli).toEqual(json);
    expect(cli).toMatchObject({
      code: "TIMEOUT",
      retryable: true,
      error: "upstream timed out",
    });
  });

  it.each([
    ["express", "4.21.2", "4.21.2"],
    ["express", "4", "4.22.3"],
    ["@types/node", "22.0.0", "22.0.0"],
  ])(
    "preserves npm:%s@%s as %s in compact, verbose, and JSON",
    async (name, requestedVersion, version) => {
      const summary = structuredClone(defaultPackageSummary);
      summary.requestedVersion = requestedVersion;
      Object.assign(summary.package, {
        name,
        version,
        latestVersion: "99.0.0",
      });
      delete summary.latestChangelogs;
      summary.selectedChangelog = {
        hasChangelog: true,
        entry: { version, body: "# Selected notes" },
      };
      const packageSummary = mock(
        async (
          _params: Parameters<PackageIntelligenceService["packageSummary"]>[0],
        ) => summary,
      );
      const service = createMockPackageIntelligenceService({ packageSummary });
      const deps = cliDeps({ packageIntelligenceService: service });
      const target = `npm:${name}@${requestedVersion}`;
      const tool = createParityMcpTool("pkg_info", {
        packageIntelligenceService: service,
      });

      for (const verbose of [false, true]) {
        const stdout = spyOn(process.stdout, "write").mockImplementation(
          () => true,
        );
        let cliText: string;
        try {
          await pkgInfoAction(target, { verbose }, deps);
          cliText = stdout.mock.calls
            .map(([chunk]) => String(chunk))
            .join("")
            .trimEnd();
        } finally {
          stdout.mockRestore();
        }
        const result = await tool.handler({ target, verbose }, {});
        expect(result.isError).toBeUndefined();
        expect(sameReport(result.content[0]?.text ?? "")).toBe(
          sameReport(cliText),
        );
        expect(cliText).toContain(`${name} @ ${version}`);
        expect(cliText).toMatch(/Registry latest\s+99\.0\.0/);
        expect(cliText).toContain("5 affect this version");
        if (requestedVersion !== version)
          expect(cliText).toMatch(/Requested\s+4/);
        expect(cliText.includes("Selected-release changelog")).toBe(verbose);
      }

      const cli = await cliJson(target, deps);
      const mcp = await tool.handler({ target, format: "json" }, {});
      expect(mcp.isError).toBeUndefined();
      expect(cli).toEqual(parseOverview(mcp.content[0]?.text ?? ""));
      expect(cli).toMatchObject({
        name,
        requestedVersion,
        version,
        latestVersion: "99.0.0",
        vulnerabilities: { affectsSelectedVersion: true, total: 5 },
        selectedChangelog: {
          hasChangelog: true,
          entry: { version, summary: "Selected notes" },
        },
      });
      expect(cli).not.toHaveProperty("vulnerabilities.affectsLatest");
      expect(cli).not.toHaveProperty("vulnerabilities.recent");
      expect(cli).not.toHaveProperty("recentChanges");
      expect(packageSummary.mock.calls).toEqual(
        [false, false, true, true, true, true].map(
          (includeVerboseFields, index) => [
            {
              registry: "NPM",
              packageName: name,
              version: requestedVersion,
              includeVerboseFields,
              ...(index >= 4 ? { compactJson: true } : {}),
              view: index >= 4 ? "json" : "text",
            },
          ],
        ),
      );
    },
  );

  it("retains typed release suggestions on both surfaces", async () => {
    const packageSummary = mock(async () => {
      throw new PackageIntelligenceVersionNotFoundError(
        "The registry has no such version.",
        "npm:express",
        "9999.0.0",
        ["5.3.0", "5.2.1"],
      );
    });
    const service = createMockPackageIntelligenceService({
      packageSummary,
    });
    const target = "npm:express@9999.0.0";
    const cli = await cliJson(
      target,
      cliDeps({ packageIntelligenceService: service }),
    );
    const { json, isError } = await mcpJson({ target }, packageSummary);

    expect(isError).toBe(true);
    for (const payload of [cli, json]) {
      expect(payload).toMatchObject({
        code: "VERSION_NOT_FOUND",
        retryable: false,
        details: {
          package: "npm:express",
          requestedVersion: "9999.0.0",
          availablePackageVersions: ["5.3.0", "5.2.1"],
        },
      });
    }
  });

  it.each([
    {
      target: "npm:example",
      message: "There is no current release.",
      extensions: { code: "NO_CURRENT_RELEASE", retryable: false },
      expected: {
        code: "BACKEND_ERROR",
        retryable: false,
        details: { graphqlCode: "NO_CURRENT_RELEASE" },
      },
    },
    {
      target: "npm:example@99.0.0",
      message: "The requested release was not published.",
      extensions: {
        code: "VERSION_NOT_FOUND",
        package: "npm:example",
        requested_version: "99.0.0",
        latest_version: "2.0.0",
        available_package_versions: ["2.0.0", "1.0.0"],
      },
      expected: {
        code: "VERSION_NOT_FOUND",
        retryable: false,
        details: {
          requestedVersion: "99.0.0",
          availablePackageVersions: ["2.0.0", "1.0.0"],
        },
      },
    },
    {
      target: "npm:example@1.0.0",
      message: "Release selection temporarily unavailable.",
      extensions: { code: "UPSTREAM_ERROR", retryable: true },
      expected: {
        code: "BACKEND_ERROR",
        retryable: true,
        details: { graphqlCode: "UPSTREAM_ERROR" },
      },
    },
  ])(
    "returns a typed lookup failure on both surfaces for $target",
    async ({ target, message, extensions, expected }) => {
      const fetchFn = mock(async (_url: unknown, init?: RequestInit) => {
        const { query } = JSON.parse(String(init?.body));
        const batch = query.includes("query PackageInfoBatch");
        return Response.json({
          data: batch
            ? { packageInfoBatch: [{ info: null }] }
            : { packageInfo: null },
          errors: [
            {
              message,
              path: batch ? ["packageInfoBatch", 0, "info"] : ["packageInfo"],
              extensions,
            },
          ],
        });
      });
      const service = new PackageIntelligenceServiceImpl(
        "https://pkgseer.test",
        createMockTokenProvider(),
        fetchFn as unknown as typeof fetch,
      );
      const cli = await cliJson(
        target,
        cliDeps({ packageIntelligenceService: service }),
      );
      const tool = createParityMcpTool("pkg_info", {
        packageIntelligenceService: service,
      });
      const mcp = await tool.handler({ target, format: "json" }, {});
      const json = parseOverview(mcp.content[0]?.text ?? "");
      expect(mcp.isError).toBe(true);
      for (const failure of [cli, json]) {
        expect(failure).toMatchObject(expected);
        expect(failure).not.toHaveProperty("version");
        expect(failure).not.toHaveProperty("details.packageOverview");
      }
      const mcpText = await tool.handler({ target }, {});
      expect(mcpText.isError).toBe(true);
      expect(mcpText.content[0]?.text).toContain(
        extensions.code === "VERSION_NOT_FOUND"
          ? "Did you mean 2.0.0, 1.0.0?"
          : message,
      );
      expect(fetchFn).toHaveBeenCalledTimes(3);
    },
  );

  it("PARITY-ERROR-ENVELOPE: INVALID_ARGUMENT (missing package name) CLI === MCP", async () => {
    // Both surfaces: parsePackageSpec rejects the bare "npm:" (no name)
    // before the shared package-summary builder or service is reached.
    const cli = await cliJson("npm:");
    const { json, isError } = await mcpJson({ target: "npm:" });

    expect(isError).toBe(true);
    expect(cli).toEqual(json);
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
});

describe("cargo CLI/MCP parity", () => {
  it("sends canonical CRATES params and returns identical metadata for alias/canonical targets", async () => {
    const fixture = {
      ...defaultPackageSummary,
      package: {
        ...defaultPackageSummary.package,
        registry: "CRATES" as const,
        name: "serde",
      },
    };
    const packageSummary = mock(
      (_params: Parameters<PackageIntelligenceService["packageSummary"]>[0]) =>
        Promise.resolve(fixture),
    );
    const service = createMockPackageIntelligenceService({ packageSummary });
    const outputs: unknown[] = [];
    for (const target of ["cargo:serde", "CrAtEs:serde", "CARGO:serde"]) {
      outputs.push(
        await cliJson(target, cliDeps({ packageIntelligenceService: service })),
      );
      const mcp = await mcpJson({ target }, packageSummary as never);
      expect(mcp.isError).toBeUndefined();
      outputs.push(mcp.json);
    }
    expect(packageSummary).toHaveBeenCalledTimes(6);
    for (const args of packageSummary.mock.calls)
      expect(args).toEqual([
        {
          registry: "CRATES",
          packageName: "serde",
          includeVerboseFields: true,
          compactJson: true,
          view: "json",
        },
      ]);
    for (const output of outputs) expect(output).toEqual(outputs[0]);
    expect(outputs[0]).toMatchObject({ registry: "crates", name: "serde" });
  });
});

describe("registry repository CLI/MCP parity", () => {
  for (const registryRepository of [
    {
      id: "maven:google",
      name: "Google Maven",
      url: "https://dl.google.com/dl/android/maven2",
    },
    {
      id: "maven:central",
      name: "Maven Central",
      url: "https://repo1.maven.org/maven2",
    },
    undefined,
  ]) {
    it(`retains text and JSON provenance: ${registryRepository?.id ?? "unknown"}`, async () => {
      const fixture = structuredClone(defaultPackageSummary);
      fixture.package.registryRepository = registryRepository;
      const packageSummary = mock(() => Promise.resolve(fixture));
      const service = createMockPackageIntelligenceService({ packageSummary });
      const cli = await cliJson(
        "npm:express",
        cliDeps({ packageIntelligenceService: service }),
      );
      const mcp = await mcpJson({ target: "npm:express" }, packageSummary);
      expect(cli).toEqual(mcp.json);
      expect(mcp.isError).toBeUndefined();
      expect(
        (cli as { registryRepository?: unknown }).registryRepository,
      ).toEqual(registryRepository);

      const writes: string[] = [];
      const writeSpy = spyOn(process.stdout, "write").mockImplementation(((
        chunk: string | Uint8Array,
      ) => {
        writes.push(
          typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk),
        );
        return true;
      }) as typeof process.stdout.write);
      try {
        await pkgInfoAction(
          "npm:express",
          {},
          cliDeps({ packageIntelligenceService: service }),
        );
      } finally {
        writeSpy.mockRestore();
      }
      const tool = createParityMcpTool("pkg_info", {
        packageIntelligenceService: service,
      });
      const result = await tool.handler({ target: "npm:express" }, {});
      for (const text of [writes.join(""), result.content[0]?.text ?? ""]) {
        if (registryRepository) {
          expect(text).toMatch(/^Repository[^\n]*\nPackage registry\s+/m);
          expect(text).toContain(registryRepository.name);
          expect(text).toContain(registryRepository.url);
        } else {
          expect(text).not.toContain("Package registry");
        }
        expect(text).toContain("All versions:");
        expect(text).toContain("Repository");
      }
    });
  }
});

describe("selected-release CLI/MCP parity", () => {
  it.each([
    ["npm:path-is-absolute", "1.0.1", "2.0.0", "DEPRECATED"],
    ["pypi:example", "1.9.3", "2.0.0", "YANKED"],
    ["nuget:preview", undefined, "1.27.0-preview.1", "PRERELEASE_EXCLUDED"],
    [
      "nuget:preview",
      "1.27.0-preview.1",
      "1.27.0-preview.1",
      "PRERELEASE_EXCLUDED",
    ],
    ["npm:express", "4.18.2", "4.18.2", undefined],
  ] as const)(
    "preserves %s selection %s in text and JSON",
    async (target, version, latestVersion, reason) => {
      const fixture = structuredClone(defaultPackageSummary);
      fixture.package.version = version;
      fixture.package.latestVersion = latestVersion;
      fixture.package.registryLatestDifference = reason
        ? { version: latestVersion, reason }
        : undefined;
      const packageSummary = mock(() => Promise.resolve(fixture));
      const service = createMockPackageIntelligenceService({ packageSummary });
      const deps = cliDeps({ packageIntelligenceService: service });
      const cli = await cliJson(target, deps);
      const mcp = await mcpJson({ target }, packageSummary);
      expect(cli).toEqual(mcp.json);
      expect(mcp.isError).toBeUndefined();
      expect(cli).toMatchObject({ latestVersion });
      if (version) expect(cli).toHaveProperty("version", version);
      else expect(cli).not.toHaveProperty("version");
      expect(
        (cli as { registryLatestDifference?: unknown })
          .registryLatestDifference,
      ).toEqual(fixture.package.registryLatestDifference);
      for (const verbose of [false, true]) {
        const writes: string[] = [];
        const writeSpy = spyOn(process.stdout, "write").mockImplementation(((
          chunk: string | Uint8Array,
        ) => {
          writes.push(
            typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk),
          );
          return true;
        }) as typeof process.stdout.write);
        try {
          await pkgInfoAction(target, { verbose }, deps);
        } finally {
          writeSpy.mockRestore();
        }
        const tool = createParityMcpTool("pkg_info", {
          packageIntelligenceService: service,
        });
        const result = await tool.handler({ target, verbose }, {});
        expect(sameReport(writes.join("").trimEnd())).toBe(
          sameReport(result.content[0]?.text ?? ""),
        );
        const text = result.content[0]?.text ?? "";
        if (reason) {
          expect(text).toContain(`latest ${latestVersion}`);
          expect(text).toContain("this version");
        }
        if (version) expect(text.split("\n")[0]).toContain(`@ ${version}`);
        else expect(text.split("\n")[0]).toContain("no selected version");
      }
    },
  );
});

describe("combined overview compatibility parity", () => {
  it.each(["skipped", "versions-only", "latest"] as const)(
    "scopes unpinned CLI and MCP affectedness for %s release evidence",
    async (evidence) => {
      const skipped = evidence !== "latest";
      const summary = structuredClone(defaultPackageSummary);
      if (skipped) {
        Object.assign(summary.package, {
          name: "path-is-absolute",
          version: "1.0.1",
          latestVersion: "2.0.0",
        });
        if (evidence === "skipped") {
          summary.package.registryLatestDifference = {
            version: "2.0.0",
            reason: "DEPRECATED",
          };
        }
      }
      const target = `npm:${summary.package.name}`;
      const packageSummary = mock(() => Promise.resolve(summary));
      const cli = await cliJson(
        target,
        cliDeps({
          packageIntelligenceService: createMockPackageIntelligenceService({
            packageSummary,
          }),
        }),
      );
      const mcp = await mcpJson({ target }, packageSummary);
      expect(mcp.isError).toBeUndefined();
      expect(cli).toEqual(mcp.json);
      const selected = "vulnerabilities.affectsSelectedVersion";
      const latest = "vulnerabilities.affectsLatest";
      expect(cli).toHaveProperty(skipped ? selected : latest, true);
      expect(cli).not.toHaveProperty(skipped ? latest : selected);
      expect(cli).toHaveProperty("vulnerabilities.recent");
    },
  );

  it.each([true, false])(
    "preserves independent history with selected security available=%s",
    async (available) => {
      const summary = structuredClone(defaultPackageSummary);
      summary.security = {
        ...summary.security!,
        vulnerabilityCount: available ? 1 : undefined,
        hasCurrentVulnerabilities: available ? true : undefined,
        assessmentStatus: available ? "AFFECTED" : undefined,
        assessmentComplete: available ? false : undefined,
        assessmentReasons: available
          ? ["RELATED_APPLICABILITY_UNPROVED"]
          : undefined,
      };
      const packageSummary = mock(() => Promise.resolve(summary));
      const cli = await cliJson(
        "npm:express",
        cliDeps({
          packageIntelligenceService: createMockPackageIntelligenceService({
            packageSummary,
          }),
        }),
      );
      const mcp = await mcpJson({ target: "npm:express" }, packageSummary);
      expect(cli).toEqual(mcp.json);
      expect(mcp.isError).toBeUndefined();
      const result = cli as {
        vulnerabilities?: {
          total: number;
          assessmentComplete?: boolean;
          recent?: unknown[];
        };
        advisoryHistory: { recent: unknown[] };
      };
      expect(result.advisoryHistory.recent).toHaveLength(2);
      if (available) {
        expect(result.vulnerabilities?.recent).toEqual(
          result.advisoryHistory.recent,
        );
        expect(result.vulnerabilities?.assessmentComplete).toBe(false);
        expect(result.vulnerabilities?.total).toBe(1);
      } else expect(result.vulnerabilities).toBeUndefined();
    },
  );
});

describe("effective overview text parity", () => {
  it.each([true, false])(
    "returns the effective result without a manual remedy, complete=%s",
    async (complete) => {
      const summary = structuredClone(defaultPackageSummary);
      summary.security = {
        ...summary.security!,
        vulnerabilityCount: 0,
        hasCurrentVulnerabilities: false,
        assessmentStatus: "NON_AFFECTING",
        assessmentComplete: complete,
        assessmentReasons: complete ? [] : ["RELATED_APPLICABILITY_UNPROVED"],
        unknownVulnerabilityCount: 0,
      };
      const packageSummary = mock(async () => summary);
      const service = createMockPackageIntelligenceService({ packageSummary });
      const output: string[] = [];
      const write = spyOn(process.stdout, "write").mockImplementation(((
        chunk: string | Uint8Array,
      ) => {
        output.push(String(chunk));
        return true;
      }) as typeof process.stdout.write);
      try {
        await pkgInfoAction(
          "npm:express",
          {},
          cliDeps({ packageIntelligenceService: service }),
        );
      } finally {
        write.mockRestore();
      }
      const tool = createParityMcpTool("pkg_info", {
        packageIntelligenceService: service,
      });
      const result = await tool.handler({ target: "npm:express" }, {});
      const cli = output.join("").trimEnd();
      const mcp = result.content[0]?.text ?? "";
      expect(cli).toBe(mcp);
      expect(cli).toContain(
        complete
          ? "None known to affect this version"
          : "None confirmed to affect this version",
      );
      expect(cli.includes("Related findings are not established")).toBe(
        !complete,
      );
      expect(cli).not.toMatch(
        /Coverage|githits pkg vulns|pkg_vulns|Review|--scope all/,
      );
      expect(packageSummary).toHaveBeenCalledTimes(2);
    },
  );
});

describe("undecided overview counts on both surfaces", () => {
  const counts = {
    coverageGaps: [
      {
        check: "advisory_sources",
        reason: "provider_unavailable",
        message: "An advisory source was unavailable.",
        nextStep: "Retry later.",
      },
      {
        advisoryCount: 3,
        check: "shipped_components",
        reason: "diverged_git_fix_boundary",
        message: "Three advisories need release evidence.",
        nextStep: "Check the publisher's releases.",
      },
    ],
    componentCoverage: [
      {
        component: "libfoo",
        componentVersion: "2.1.0",
        platform: "linux_x86_64",
        unresolvedAdvisoryCount: 3,
        continuingAdvisoryCount: 1,
      },
    ],
    undecidedOutsideComponentsCount: 1,
    undecidedBundledAdvisoryCount: 2,
    affectedSeveritySummary: {
      critical: 0,
      high: 0,
      medium: 0,
      low: 0,
      unscored: 0,
    },
    affectedMalwareCount: 1,
  };
  function summaryWithCounts(): PackageSummary {
    const summary = structuredClone(defaultPackageSummary);
    summary.security = {
      ...summary.security!,
      vulnerabilityCount: 1,
      assessmentStatus: "AFFECTED",
      assessmentComplete: false,
      unknownVulnerabilityCount: 0,
      ...counts,
    };
    return summary;
  }
  async function cliText(
    spec: string | undefined,
    options: { package?: string[]; verbose?: boolean },
    service: PackageIntelligenceService,
  ): Promise<string> {
    const output: string[] = [];
    const write = spyOn(process.stdout, "write").mockImplementation(((
      chunk: string | Uint8Array,
    ) => {
      output.push(String(chunk));
      return true;
    }) as typeof process.stdout.write);
    try {
      await pkgInfoAction(
        spec,
        options,
        cliDeps({ packageIntelligenceService: service }),
      );
    } finally {
      write.mockRestore();
    }
    return output.join("").trimEnd();
  }
  it.each([false, true])(
    "renders the same statement and report pointer in CLI and MCP text (verbose=%s)",
    async (verbose) => {
      const packageSummary = mock(async () => summaryWithCounts());
      const service = createMockPackageIntelligenceService({ packageSummary });
      const cli = await cliText("npm:express", { verbose }, service);
      const tool = createParityMcpTool("pkg_info", {
        packageIntelligenceService: service,
      });
      const result = await tool.handler({ target: "npm:express", verbose }, {});
      const mcp = result.content[0]?.text ?? "";
      expect(sameReport(cli)).toBe(sameReport(mcp));
      expect(cli).toMatch(
        /1 affects this version \(1 malware\)[\s\S]*GitHits could not determine whether 2 more bundled advisories\s+apply\.\s+Some\s+bundled\s+checks\s+are\s+still\s+running;\s+read\s+again\s+later\.[\s\S]*whether 1 advisory\s+applies to the\s+package or to bundled files it could not\s+identify\.\n\s+Reasons and IDs: githits pkg vulns 'npm:express@4\.18\.2' --verbose\n/,
      );
      expect(mcp).toContain(
        'Reasons and IDs: pkg_vulns target="npm:express@4.18.2" verbose=true',
      );
      expect(cli).toContain("An advisory source was unavailable. Retry later.");
      expect(cli).not.toContain("Three advisories");
      for (const [params] of packageSummary.mock.calls as unknown as [
        { view?: string },
      ][])
        expect(params.view).toBe("text");
    },
  );

  it("renders the counts for every batch item on both surfaces", async () => {
    const other = summaryWithCounts();
    Object.assign(other.security!, {
      vulnerabilityCount: 5,
      affectedMalwareCount: 0,
      affectedSeveritySummary: {
        critical: 1,
        high: 3,
        medium: 0,
        low: 0,
        unscored: 1,
      },
      undecidedBundledAdvisoryCount: 7,
      versionMatchedBundledAdvisoryCount: 3,
      versionMatchedBundledSeveritySummary: {
        critical: 0,
        high: 2,
        medium: 0,
        low: 0,
        unscored: 1,
      },
    });
    const packageSummaryBatch = mock(async (_params: { view?: string }) => [
      { info: summaryWithCounts() },
      { info: other },
    ]);
    const service = createMockPackageIntelligenceService({
      packageSummaryBatch,
    });
    const cli = await cliText(
      undefined,
      { package: ["npm:express@4.18.2", "npm:express"] },
      service,
    );
    const tool = createParityMcpTool("pkg_info", {
      packageIntelligenceService: service,
    });
    const result = await tool.handler(
      { targets: ["npm:express@4.18.2", "npm:express"] },
      {},
    );
    const mcp = result.content[0]?.text ?? "";
    expect(sameReport(cli)).toBe(sameReport(mcp));
    expect(cli.replace(/\s+/g, " ")).toMatch(
      /1 affects this version \(1 malware\).*whether 2 more bundled.*5 affect this version \(1 critical, 3 high, 1 unrated\).*3 more possibly affect bundled components \(2 high, 1 unrated\)\..*whether 4 other bundled/,
    );
    expect(cli.match(/Reasons and IDs: /g)).toHaveLength(2);
    expect(packageSummaryBatch.mock.calls.map(([params]) => params)).toEqual([
      expect.objectContaining({ view: "text" }),
      expect.objectContaining({ view: "text" }),
    ]);
  });
});

// PARITY TEST — enforces rule IDs from docs/implementation/mcp-cli-parity.md:
//   PARITY-JSON-KEYS       CLI --json output and MCP text payload parse to
//                          deepEqual JSON objects for equivalent inputs.
//   PARITY-ERROR-ENVELOPE  Both surfaces emit { error, code, retryable,
//                          details? } on every error path; MCP error text is
//                          always valid JSON.
//
// Assertion policy (matches the other pkg-intel parity tests):
//   - Service-sourced success / error fixtures use `toEqual`: both
//     surfaces route through the same request builder and envelope
//     shaper, so envelopes are byte-identical.
//   - `INVALID_ARGUMENT` fixtures use `toMatchObject` when surface
//     wording can differ; identical compact targets use `toEqual`.

import { describe, expect, it, mock, spyOn } from "bun:test";
import {
  type ChangelogReport,
  PackageIntelligenceBackendError,
  PackageIntelligenceTargetNotFoundError,
  PackageIntelligenceVersionNotFoundError,
} from "@githits/core-internal";
import {
  type PkgChangelogCommandDependencies,
  pkgChangelogAction,
} from "../commands/pkg/changelog.js";
import {
  createMockPackageIntelligenceService,
  defaultChangelogReport,
} from "../services/test-helpers.js";
import {
  createParityMcpTool,
  isProcessExitSentinel,
} from "./parity-test-helpers.js";

function cliDeps(
  overrides: Partial<PkgChangelogCommandDependencies> = {},
): PkgChangelogCommandDependencies {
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
  options: Parameters<typeof pkgChangelogAction>[1] = {},
  deps: PkgChangelogCommandDependencies = cliDeps(),
): Promise<unknown> {
  const logSpy = spyOn(console, "log").mockImplementation(() => {});
  const errSpy = spyOn(console, "error").mockImplementation(() => {});
  const exitSpy = spyOn(process, "exit").mockImplementation(() => {
    throw new Error("process.exit");
  });
  try {
    try {
      await pkgChangelogAction(spec, { ...options, json: true }, deps);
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

interface McpArgs {
  changes?: string;
  target: string;
  limit?: number;
  omit_bodies?: boolean;
  verbatim?: boolean;
  verbose?: boolean;
}

async function mcpJson(
  args: McpArgs,
  packageChangelogMock?: () => Promise<ChangelogReport>,
): Promise<{ json: unknown; isError: boolean | undefined }> {
  const service = createMockPackageIntelligenceService(
    packageChangelogMock
      ? { packageChangelog: packageChangelogMock as never }
      : {},
  );
  const tool = createParityMcpTool("pkg_changelog", {
    packageIntelligenceService: service,
  });
  const result = await tool.handler({ ...args, format: "json" }, {});
  const text = result.content[0]?.text ?? "";
  return { json: JSON.parse(text), isError: result.isError };
}

describe("package_changelog parity", () => {
  it("PARITY-JSON-KEYS: happy latest-mode CLI === MCP", async () => {
    const fn = mock(() => Promise.resolve(defaultChangelogReport));
    const cli = await cliJson(
      "npm:express",
      {},
      cliDeps({
        packageIntelligenceService: createMockPackageIntelligenceService({
          packageChangelog: fn as never,
        }),
      }),
    );
    const { json, isError } = await mcpJson(
      { target: "npm:express" },
      fn as never,
    );
    expect(isError).toBeUndefined();
    expect(cli).toEqual(json);
    const envelope = cli as {
      registry: string;
      name: string;
      source: string;
      mode: string;
      entries: { count: number; items: unknown[] };
    };
    expect(envelope.registry).toBe("npm");
    expect(envelope.name).toBe("express");
    expect(envelope.source).toBe("releases");
    expect(envelope.mode).toBe("latest");
    expect(envelope.entries.count).toBe(2);
  });

  it("PARITY-JSON-KEYS: exact pin CLI === MCP", async () => {
    const exactReport: ChangelogReport = {
      ...defaultChangelogReport,
      entries: [{ ...defaultChangelogReport.entries[0]!, hasChangelog: true }],
    };
    const fn = mock(() => Promise.resolve(exactReport));
    const cli = await cliJson(
      "npm:express@5.2.1",
      {},
      cliDeps({
        packageIntelligenceService: createMockPackageIntelligenceService({
          packageChangelog: fn as never,
        }),
      }),
    );
    const { json } = await mcpJson(
      { target: "npm:express@5.2.1" },
      fn as never,
    );
    expect(cli).toEqual(json);
    const envelope = cli as {
      mode: string;
      filter?: { version?: string };
      entries: { items: Array<{ hasChangelog?: boolean; version?: string }> };
    };
    expect(envelope.mode).toBe("exact");
    expect(envelope.filter?.version).toBe("5.2.1");
    expect(envelope.entries.items[0]?.hasChangelog).toBe(true);
    expect(envelope.entries.items[0]?.version).toBe("5.2.1");
  });

  it("PARITY-JSON-KEYS: range mode echoes filter and flips mode", async () => {
    const rangeReport: ChangelogReport = {
      ...defaultChangelogReport,
      entries: [defaultChangelogReport.entries[0]!],
    };
    const fn = mock(() => Promise.resolve(rangeReport));
    const cli = await cliJson(
      "npm:express@5.0.0..",
      {},
      cliDeps({
        packageIntelligenceService: createMockPackageIntelligenceService({
          packageChangelog: fn as never,
        }),
      }),
    );
    const { json } = await mcpJson(
      { target: "npm:express@5.0.0.." },
      fn as never,
    );
    expect(cli).toEqual(json);
    const envelope = cli as {
      mode: string;
      filter?: { fromVersion?: string };
    };
    expect(envelope.mode).toBe("range");
    expect(envelope.filter?.fromVersion).toBe("5.0.0");
  });

  it("PARITY-JSON-KEYS: Pub exact build version preserves release evidence CLI === MCP", async () => {
    const exactReport: ChangelogReport = {
      source: "releases",
      entries: [
        {
          version: "1.2.3+build.7",
          normalizedVersion: "1.2.3+build.7",
          publishedAt: "2026-03-04T12:00:00Z",
          htmlUrl: "https://example.com/releases/1-2-3",
          hasChangelog: true,
        },
      ],
    };
    const fn = mock(() => Promise.resolve(exactReport));
    const target = "pub:Synthetic_Pub@1.2.3+build.7";
    const cli = await cliJson(
      target,
      {},
      cliDeps({
        packageIntelligenceService: createMockPackageIntelligenceService({
          packageChangelog: fn as never,
        }),
      }),
    );
    const { json, isError } = await mcpJson({ target }, fn as never);

    expect(isError).toBeUndefined();
    expect(cli).toEqual(json);
    const calls = fn.mock.calls as unknown as Array<[Record<string, unknown>]>;
    expect(calls).toHaveLength(2);
    expect(
      calls.map(([params]) => ({
        registry: params.registry,
        packageName: params.packageName,
        version: params.version,
      })),
    ).toEqual([
      {
        registry: "PUB",
        packageName: "Synthetic_Pub",
        version: "1.2.3+build.7",
      },
      {
        registry: "PUB",
        packageName: "Synthetic_Pub",
        version: "1.2.3+build.7",
      },
    ]);
    expect(cli).toMatchObject({
      registry: "pub",
      name: "Synthetic_Pub",
      mode: "exact",
      source: "releases",
      filter: { version: "1.2.3+build.7" },
      entries: {
        count: 1,
        items: [
          {
            version: "1.2.3+build.7",
            normalizedVersion: "1.2.3+build.7",
            publishedAt: "2026-03-04T12:00:00Z",
            htmlUrl: "https://example.com/releases/1-2-3",
            hasChangelog: true,
          },
        ],
      },
    });
  });

  it("PARITY-JSON-KEYS: Pub range build bounds preserve release evidence CLI === MCP", async () => {
    const rangeReport: ChangelogReport = {
      source: "releases",
      entries: [
        {
          version: "1.2.4+build.8",
          normalizedVersion: "1.2.4+build.8",
          publishedAt: "2026-03-05T12:00:00Z",
          htmlUrl: "https://example.com/releases/1-2-4",
        },
      ],
    };
    const fn = mock(() => Promise.resolve(rangeReport));
    const target = "pub:Synthetic_Pub@1.2.3+build.7..1.2.4+build.8";
    const cli = await cliJson(
      target,
      {},
      cliDeps({
        packageIntelligenceService: createMockPackageIntelligenceService({
          packageChangelog: fn as never,
        }),
      }),
    );
    const { json, isError } = await mcpJson({ target }, fn as never);

    expect(isError).toBeUndefined();
    expect(cli).toEqual(json);
    const calls = fn.mock.calls as unknown as Array<[Record<string, unknown>]>;
    expect(calls).toHaveLength(2);
    expect(
      calls.map(([params]) => ({
        registry: params.registry,
        packageName: params.packageName,
        fromVersion: params.fromVersion,
        toVersion: params.toVersion,
      })),
    ).toEqual([
      {
        registry: "PUB",
        packageName: "Synthetic_Pub",
        fromVersion: "1.2.3+build.7",
        toVersion: "1.2.4+build.8",
      },
      {
        registry: "PUB",
        packageName: "Synthetic_Pub",
        fromVersion: "1.2.3+build.7",
        toVersion: "1.2.4+build.8",
      },
    ]);
    expect(cli).toMatchObject({
      registry: "pub",
      name: "Synthetic_Pub",
      mode: "range",
      source: "releases",
      filter: {
        fromVersion: "1.2.3+build.7",
        toVersion: "1.2.4+build.8",
      },
      entries: {
        count: 1,
        items: [
          {
            version: "1.2.4+build.8",
            normalizedVersion: "1.2.4+build.8",
            publishedAt: "2026-03-05T12:00:00Z",
            htmlUrl: "https://example.com/releases/1-2-4",
          },
        ],
      },
    });
  });

  it("PARITY-JSON-KEYS: no-body (CLI --no-body === MCP omit_bodies: true)", async () => {
    const fn = mock(() => Promise.resolve(defaultChangelogReport));
    const cli = await cliJson(
      "npm:express",
      { body: false },
      cliDeps({
        packageIntelligenceService: createMockPackageIntelligenceService({
          packageChangelog: fn as never,
        }),
      }),
    );
    const { json } = await mcpJson(
      { target: "npm:express", omit_bodies: true },
      fn as never,
    );
    expect(cli).toEqual(json);
    const envelope = cli as {
      entries: { items: Array<{ body?: string }> };
    };
    for (const item of envelope.entries.items) {
      expect(item.body).toBeUndefined();
    }
  });

  it("PARITY-JSON-KEYS: default omits bodies on both surfaces", async () => {
    const fn = mock(() => Promise.resolve(defaultChangelogReport));
    const cli = await cliJson(
      "npm:express",
      {},
      cliDeps({
        packageIntelligenceService: createMockPackageIntelligenceService({
          packageChangelog: fn as never,
        }),
      }),
    );
    const { json } = await mcpJson({ target: "npm:express" }, fn as never);
    expect(cli).toEqual(json);
    const envelope = cli as {
      entries: { items: Array<{ body?: string }> };
    };
    expect(envelope.entries.items[0]?.body).toBeUndefined();
  });

  it("PARITY-JSON-KEYS: empty entries lossless on both surfaces", async () => {
    const emptyReport: ChangelogReport = {
      ...defaultChangelogReport,
      source: undefined,
      entries: [],
    };
    const fn = mock(() => Promise.resolve(emptyReport));
    const cli = await cliJson(
      "npm:express",
      {},
      cliDeps({
        packageIntelligenceService: createMockPackageIntelligenceService({
          packageChangelog: fn as never,
        }),
      }),
    );
    const { json } = await mcpJson({ target: "npm:express" }, fn as never);
    expect(cli).toEqual(json);
    const envelope = cli as {
      source?: string;
      entries: { count: number; items: unknown[] };
    };
    expect(envelope.source).toBeUndefined();
    expect(envelope.entries.count).toBe(0);
    expect(envelope.entries.items).toEqual([]);
  });

  it("PARITY-JSON-KEYS: package version entries without source succeed on both surfaces", async () => {
    const noSourceReport: ChangelogReport = {
      ...defaultChangelogReport,
      source: undefined,
      entries: [defaultChangelogReport.entries[0]!],
    };
    const fn = mock(() => Promise.resolve(noSourceReport));
    const cli = await cliJson(
      "npm:express",
      {},
      cliDeps({
        packageIntelligenceService: createMockPackageIntelligenceService({
          packageChangelog: fn as never,
        }),
      }),
    );
    const { json, isError } = await mcpJson(
      { target: "npm:express" },
      fn as never,
    );
    expect(isError).toBeUndefined();
    expect(cli).toEqual(json);
    const envelope = cli as {
      source?: string;
      entries: { count: number; items: Array<{ version?: string }> };
    };
    expect(envelope.source).toBeUndefined();
    expect(envelope.entries.count).toBe(1);
    expect(envelope.entries.items[0]?.version).toBe("5.2.1");
  });

  it("PARITY-ERROR-ENVELOPE: PackageIntelligenceTargetNotFoundError (package missing) identical", async () => {
    const fn = mock(() =>
      Promise.reject(
        new PackageIntelligenceTargetNotFoundError("Package not found"),
      ),
    );
    const cli = await cliJson(
      "npm:does-not-exist",
      {},
      cliDeps({
        packageIntelligenceService: createMockPackageIntelligenceService({
          packageChangelog: fn as never,
        }),
      }),
    );
    const { json } = await mcpJson(
      { target: "npm:does-not-exist" },
      fn as never,
    );
    expect(cli).toEqual(json);
    expect((cli as { code: string }).code).toBe("NOT_FOUND");
  });

  it("PARITY-ERROR-ENVELOPE: VERSION_NOT_FOUND with structured details identical", async () => {
    const fn = mock(() =>
      Promise.reject(
        new PackageIntelligenceVersionNotFoundError(
          "No matching version found",
          "npm:express",
          "5.2.999",
          undefined,
        ),
      ),
    );
    const cli = await cliJson(
      "npm:express@5.2.999",
      {},
      cliDeps({
        packageIntelligenceService: createMockPackageIntelligenceService({
          packageChangelog: fn as never,
        }),
      }),
    );
    const { json } = await mcpJson(
      { target: "npm:express@5.2.999" },
      fn as never,
    );
    expect(cli).toEqual(json);
    const envelope = cli as {
      code: string;
      details?: { package?: string; requestedVersion?: string };
    };
    expect(envelope.code).toBe("VERSION_NOT_FOUND");
    expect(envelope.details?.package).toBe("npm:express");
    expect(envelope.details?.requestedVersion).toBe("5.2.999");
  });

  it("PARITY-ERROR-ENVELOPE: BACKEND_ERROR identical on both surfaces", async () => {
    const fn = mock(() =>
      Promise.reject(
        new PackageIntelligenceBackendError(
          "Upstream timed out",
          504,
          "UPSTREAM_ERROR",
          true,
        ),
      ),
    );
    const cli = await cliJson(
      "npm:express",
      {},
      cliDeps({
        packageIntelligenceService: createMockPackageIntelligenceService({
          packageChangelog: fn as never,
        }),
      }),
    );
    const { json } = await mcpJson({ target: "npm:express" }, fn as never);
    expect(cli).toEqual(json);
    expect((cli as { code: string }).code).toBe("BACKEND_ERROR");
    expect((cli as { retryable: boolean }).retryable).toBe(true);
  });

  it("PARITY-ERROR-ENVELOPE: INVALID_ARGUMENT for repository targets matches on both surfaces", async () => {
    const cli = await cliJson("github:expressjs/express", {});
    const { json } = await mcpJson({ target: "github:expressjs/express" });
    expect(cli).toEqual(json);
    expect(cli).toMatchObject({
      code: "INVALID_ARGUMENT",
      error: expect.stringContaining("package-only"),
      retryable: false,
    });
  });

  it("PARITY-ERROR-ENVELOPE: INVALID_ARGUMENT for from + limit matches on both surfaces", async () => {
    const cli = await cliJson("npm:express", { from: "5.0.0", limit: "10" });
    const { json } = await mcpJson({
      target: "npm:express@5.0.0..",
      limit: 10,
    });
    expect(cli).toMatchObject({
      code: "INVALID_ARGUMENT",
      error: expect.stringContaining("latest-mode"),
      retryable: false,
    });
    expect(json).toMatchObject({
      code: "INVALID_ARGUMENT",
      error: expect.stringContaining("latest-mode"),
      retryable: false,
    });
  });
});

describe("changelog statement and view parity", () => {
  it.each([
    "unclassified",
    "without_notes",
    "commit_analysis_incomplete",
  ] as const)(
    "distinguishes %s in exact CLI and MCP text and JSON",
    async (state) => {
      const target = "hex:plug@1.20.4";
      const report = structuredClone(defaultChangelogReport);
      const hasNotes = state === "unclassified";
      report.entries = [
        {
          ...report.entries[0]!,
          version: "1.20.4",
          hasChangelog: hasNotes,
          body: hasNotes ? "Publisher's release note" : undefined,
        },
      ];
      const statements = report.statements!;
      statements.items = hasNotes
        ? [
            {
              ...statements.items[0]!,
              version: "1.20.4",
              text: "Publisher's release note",
              fullText: undefined,
              classification: null,
            },
          ]
        : [];
      statements.totalCount = statements.matchingCount =
        statements.items.length;
      statements.coverage = [
        {
          version: "1.20.4",
          status: hasNotes ? "NOT_ASSESSED" : "WITHOUT_NOTES",
          statementsTotal: statements.totalCount,
          statementsAssessed: 0,
          statementsNotAssessed: statements.totalCount,
          statementsNoImpact: 0,
          statementsUnclassified: 0,
          ...(state === "commit_analysis_incomplete"
            ? { generation: { status: "PENDING", reason: "generating" } }
            : {}),
        },
      ];
      const packageChangelog = mock(async () => report);
      const service = createMockPackageIntelligenceService({
        packageChangelog,
      });
      const deps = cliDeps({ packageIntelligenceService: service });
      const cli = await cliJson(target, {}, deps);
      expect(cli).toEqual((await mcpJson({ target }, packageChangelog)).json);
      expect(cli).toHaveProperty("entries.items.0.hasChangelog", hasNotes);
      expect(cli).toHaveProperty(
        "statements.coverage.0.status",
        hasNotes ? "not_assessed" : "without_notes",
      );
      if (hasNotes) {
        expect(cli).toHaveProperty("statements.items.0.classification", null);
        expect(cli).toHaveProperty(
          "statements.items.0.classificationStatus",
          "unclassified",
        );
      }
      if (state === "without_notes") {
        expect(cli).not.toHaveProperty("analysis");
      } else {
        expect(cli).toHaveProperty(
          "analysis.0.kind",
          hasNotes ? "classification_incomplete" : state,
        );
        expect(cli).toHaveProperty(
          "analysis.0.retry.cli",
          `githits pkg changelog ${target}`,
        );
        expect(cli).toHaveProperty("analysis.0.retry.mcp", {
          tool: "pkg_changelog",
          arguments: { target },
        });
      }

      const write = spyOn(process.stdout, "write").mockImplementation(
        () => true,
      );
      let cliText: string;
      try {
        await pkgChangelogAction(target, {}, deps);
        cliText = write.mock.calls.map(([chunk]) => String(chunk)).join("");
      } finally {
        write.mockRestore();
      }
      const tool = createParityMcpTool("pkg_changelog", {
        packageIntelligenceService: service,
      });
      const mcpText = (await tool.handler({ target }, {})).content[0]!.text!;
      for (const raw of [cliText, mcpText]) {
        const text = Bun.stripANSI(raw).replace(/\s+/g, " ");
        expect(
          text.includes(
            "Upstream release notes aren't available to this request",
          ),
        ).toBe(!hasNotes);
        expect(text.includes("[unclassified] Publisher's release note")).toBe(
          hasNotes,
        );
        expect(
          text.includes("GitHits hasn't checked all the release notes yet"),
        ).toBe(hasNotes);
        expect(
          text.includes("GitHits commit analysis is queued or running."),
        ).toBe(state === "commit_analysis_incomplete");
        if (state === "commit_analysis_incomplete") {
          expect(text).toMatch(
            /1\.20\.4(?: \([^)]+\))? Upstream release notes aren't available to this request and GitHits commit analysis is queued or running\. Please retry later with/,
          );
        }
        expect(text).not.toMatch(/release notes.*\bpending\b/i);
      }
      expect(
        cliText
          .replace(/\s+/g, " ")
          .includes(`githits pkg changelog ${target}`),
      ).toBe(state !== "without_notes");
      expect(
        mcpText
          .replace(/\s+/g, " ")
          .includes(`pkg_changelog {"target":"${target}"}`),
      ).toBe(state !== "without_notes");
    },
  );
  for (const target of [
    "npm:express",
    "npm:express@5.2.1",
    "npm:express@5.0.0..5.2.1",
  ]) {
    it(`${target}: generated JSON evidence matches across hosts`, async () => {
      const report = structuredClone(defaultChangelogReport);
      const commits = [{ sha: "abcdef0123456789", url: null }];
      Object.assign(report.statements!.items[0]!, {
        source: "GENERATED",
        url: undefined,
        heading: undefined,
        commits,
      });
      const generation = {
        status: "GENERATED" as const,
        reason: null,
      };
      report.statements!.coverage[0]!.generation = generation;
      const fn = mock(async () => report);
      const cli = await cliJson(
        target,
        {},
        cliDeps({
          packageIntelligenceService: createMockPackageIntelligenceService({
            packageChangelog: fn,
          }),
        }),
      );
      const mcp = await mcpJson({ target }, fn);
      expect(cli).toEqual(mcp.json);
      expect(cli).toHaveProperty("statements.items.0.commits", [
        commits[0]!.sha,
      ]);
      expect(cli).toHaveProperty("statements.coverage.0.generation", {
        status: "generated",
      });
    });
  }
  it("keeps MCP generated text compact even with many cited commits", async () => {
    const report = structuredClone(defaultChangelogReport);
    Object.assign(report.statements!.items[0]!, {
      source: "GENERATED",
      url: undefined,
      heading: undefined,
      commits: Array.from({ length: 7 }, (_, i) => ({
        sha: `abcdef${i}123456789`,
        url: null,
      })),
    });
    report.statements!.coverage[0]!.generation = {
      status: "GENERATED",
      reason: null,
    };
    const tool = createParityMcpTool("pkg_changelog", {
      packageIntelligenceService: createMockPackageIntelligenceService({
        packageChangelog: mock(async () => report),
      }),
    });
    const result = await tool.handler({ target: "npm:express" }, {});
    const text = result.content[0]!.text!.replace(/\s+/g, " ");
    expect(text).toContain("(generated from commits)");
    expect(text).not.toContain("Cited commits");
    expect(text).not.toContain("abcdef0");
    expect(text).not.toContain("Server notice");
    expect(text).not.toContain("--json");
  });
  for (const target of [
    "npm:express",
    "npm:express@5.2.1",
    "npm:express@5.0.0..5.2.1",
  ]) {
    for (const changes of ["actionable", "important", "all"]) {
      it(`${target} ${changes}: JSON evidence and wire request match`, async () => {
        const fn = mock(() => Promise.resolve(defaultChangelogReport));
        const cli = await cliJson(
          target,
          { changes },
          cliDeps({
            packageIntelligenceService: createMockPackageIntelligenceService({
              packageChangelog: fn,
            }),
          }),
        );
        const mcp = await mcpJson({ target, changes }, fn);
        expect(cli).toEqual(mcp.json);
        expect(cli).not.toHaveProperty("entries.items.0.body");
        expect(cli).not.toHaveProperty("statements.items.0.fullText");
        expect(cli).toHaveProperty("statements.items.0.text");
        const calls = fn.mock.calls as unknown as Array<
          [Record<string, unknown>]
        >;
        expect(calls[0]?.[0]).toEqual(calls[1]?.[0]);
        expect(calls[0]?.[0]?.statementTiers).toEqual(
          changes === "actionable"
            ? ["MUST_ACT"]
            : changes === "important"
              ? ["MUST_ACT", "SHOULD_KNOW"]
              : undefined,
        );
        expect(calls[0]?.[0]?.includeJsonFields).toBe(true);
      });
    }
  }
  for (const alias of ["verbatim", "verbose"] as const) {
    it(`original-note JSON via ${alias} matches, with changes ignored`, async () => {
      const cli = await cliJson("npm:express", {
        [alias]: true,
        changes: "ignored",
      });
      const mcp = await mcpJson({
        target: "npm:express",
        [alias]: true,
        changes: "ignored",
      });
      expect(cli).toEqual(mcp.json);
      expect(cli).toHaveProperty("entries.items.0.body");
      expect(cli).not.toHaveProperty("statements");
      expect(cli).not.toHaveProperty("filter.changes");
    });
    it(`${alias} conflicts with timeline identically`, async () => {
      const cli = await cliJson("npm:express", { [alias]: true, body: false });
      const mcp = await mcpJson({
        target: "npm:express",
        [alias]: true,
        omit_bodies: true,
      });
      expect(cli).toEqual(mcp.json);
      expect(cli).toHaveProperty("code", "INVALID_ARGUMENT");
    });
  }
  it("shares the same complete statement text", async () => {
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
      await pkgChangelogAction("npm:express", {}, cliDeps());
    } finally {
      writeSpy.mockRestore();
    }
    const tool = createParityMcpTool("pkg_changelog", {
      packageIntelligenceService: createMockPackageIntelligenceService(),
    });
    const result = await tool.handler({ target: "npm:express" }, {});
    expect(result.content[0]?.text).toBe(
      Bun.stripANSI(writes.join("")).trimEnd(),
    );
  });
});

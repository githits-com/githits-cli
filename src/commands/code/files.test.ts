import { afterEach, describe, expect, it, mock, spyOn } from "bun:test";
import {
  AuthenticationError,
  CodeNavigationIndexingError,
  CodeNavigationTargetNotFoundError,
  parseCodeContextResult,
} from "@githits/core-internal";
import { mapCodeNavigationError } from "@githits/mcp/internal";
import { Command } from "commander";
import {
  createMockCodeNavigationService,
  defaultListFilesResult,
} from "../../services/test-helpers.js";
import { formatIndexingError } from "./code-nav-cli-helpers.js";
import {
  type PkgFilesCommandDependencies,
  pkgFilesAction,
  registerCodeFilesCommand,
} from "./files.js";

describe("pkgFilesAction", () => {
  it.each([
    {
      estimate: { elapsedSeconds: 5 },
      unavailableReason: "NO_HISTORY" as const,
      wait: 30000,
    },
    {
      estimate: { lowerSeconds: 7, upperSeconds: 10 },
      unavailableReason: undefined,
      wait: 20000,
    },
  ])(
    "renders one evidence-based wait for pending handoff %j",
    ({ estimate, unavailableReason, wait }) => {
      let caught: unknown;
      try {
        parseCodeContextResult({
          codeIndexState: "INDEXING",
          indexingEstimate: null,
          indexingEstimates: [
            {
              kind: "REPOSITORY",
              targets: ["npm:express"],
              estimate,
              unavailableReason,
            },
          ],
        });
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(CodeNavigationIndexingError);
      const mapped = mapCodeNavigationError(caught);
      const output = formatIndexingError(mapped);
      expect(mapped.message).toBe("Target is indexing.");
      expect(output).toContain(`--wait ${wait}`);
      expect(output).not.toContain("wait_timeout_ms");
      expect(output).not.toContain("60000");
      expect(output.match(/Retry this request/g)).toHaveLength(1);
      expect(output).toEndWith(`Retry this request with --wait ${wait}.`);
    },
  );
  const mcpUrl = "https://mcp.githits.com";

  it("points legacy help to the unified list command", () => {
    const help = registerCodeFilesCommand(new Command("pkg")).helpInformation();
    expect(help).toContain(
      "Deprecated: use `githits list <target> [paths...]`",
    );
  });

  function createDeps(
    overrides: Partial<PkgFilesCommandDependencies> = {},
  ): PkgFilesCommandDependencies {
    return {
      codeNavigationService: createMockCodeNavigationService(),
      codeNavigationUrl: "https://pkgseer.dev",
      hasValidToken: true,
      mcpUrl,
      ...overrides,
    };
  }

  it("renders default plain stdout = bare paths only", async () => {
    const writes: string[] = [];
    const writeSpy = spyOn(process.stdout, "write").mockImplementation(((
      chunk: string | Uint8Array,
    ) => {
      writes.push(
        typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk),
      );
      return true;
    }) as typeof process.stdout.write);

    await pkgFilesAction("npm:express", undefined, {}, createDeps());

    const combined = writes.join("");
    expect(combined).toContain("src/index.js");
    expect(combined).toContain("src/lib/app.js");
    // Plain mode: no header on stdout — pipes stay clean.
    expect(combined).not.toContain("express · npm");
    expect(combined).not.toContain("2 files");
    writeSpy.mockRestore();
  });

  it("default plain output has paths only — no classification", async () => {
    const writes: string[] = [];
    const writeSpy = spyOn(process.stdout, "write").mockImplementation(((
      chunk: string | Uint8Array,
    ) => {
      writes.push(
        typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk),
      );
      return true;
    }) as typeof process.stdout.write);

    await pkgFilesAction("npm:express", undefined, {}, createDeps());

    const combined = writes.join("");
    // Classification labels (language/fileType/byteSize) are
    // verbose-only — absent from the default output.
    expect(combined).not.toMatch(/javascript/i);
    expect(combined).not.toContain("KB");
    writeSpy.mockRestore();
  });

  it("verbose output includes classification annotations", async () => {
    const writes: string[] = [];
    const writeSpy = spyOn(process.stdout, "write").mockImplementation(((
      chunk: string | Uint8Array,
    ) => {
      writes.push(
        typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk),
      );
      return true;
    }) as typeof process.stdout.write);

    await pkgFilesAction(
      "npm:express",
      undefined,
      { verbose: true },
      createDeps(),
    );

    const combined = writes.join("");
    // `defaultListFilesResult` includes language metadata; verbose
    // mode surfaces it inline.
    expect(combined).toMatch(/javascript/i);
    writeSpy.mockRestore();
  });

  it("forwards positional path-prefix to the service", async () => {
    const listFiles = mock(() => Promise.resolve(defaultListFilesResult));
    const service = createMockCodeNavigationService({ listFiles });
    const writeSpy = spyOn(process.stdout, "write").mockImplementation(
      (() => true) as typeof process.stdout.write,
    );
    await pkgFilesAction(
      "npm:express",
      "src/middleware",
      {},
      createDeps({ codeNavigationService: service }),
    );
    const calls = listFiles.mock.calls as unknown as Array<
      [{ pathPrefix?: string }]
    >;
    expect(calls[0]?.[0]?.pathPrefix).toBe("src/middleware");
    writeSpy.mockRestore();
  });

  it("forwards positional path-prefix in --repo-url mode", async () => {
    const listFiles = mock(() => Promise.resolve(defaultListFilesResult));
    const service = createMockCodeNavigationService({ listFiles });
    const writeSpy = spyOn(process.stdout, "write").mockImplementation(
      (() => true) as typeof process.stdout.write,
    );
    await pkgFilesAction(
      "lib/",
      undefined,
      {
        repoUrl: "https://github.com/expressjs/express",
        gitRef: "main",
      },
      createDeps({ codeNavigationService: service }),
    );
    const calls = listFiles.mock.calls as unknown as Array<
      [{ pathPrefix?: string; target: { repoUrl?: string } }]
    >;
    expect(calls[0]?.[0]?.pathPrefix).toBe("lib/");
    expect(calls[0]?.[0]?.target.repoUrl).toBe(
      "https://github.com/expressjs/express",
    );
    writeSpy.mockRestore();
  });

  it("treats github.com shorthand positional specs as repository targets", async () => {
    const listFiles = mock(() => Promise.resolve(defaultListFilesResult));
    const service = createMockCodeNavigationService({ listFiles });
    const writeSpy = spyOn(process.stdout, "write").mockImplementation(
      (() => true) as typeof process.stdout.write,
    );
    await pkgFilesAction(
      "github.com/expressjs/express",
      undefined,
      {},
      createDeps({ codeNavigationService: service }),
    );
    const calls = listFiles.mock.calls as unknown as Array<
      [{ target: { repoUrl?: string } }]
    >;
    expect(calls[0]?.[0]?.target.repoUrl).toBe(
      "https://github.com/expressjs/express",
    );
    writeSpy.mockRestore();
  });

  it("forwards advanced file filters to the service", async () => {
    const listFiles = mock(() => Promise.resolve(defaultListFilesResult));
    const service = createMockCodeNavigationService({ listFiles });
    const writeSpy = spyOn(process.stdout, "write").mockImplementation(
      (() => true) as typeof process.stdout.write,
    );
    await pkgFilesAction(
      "npm:express",
      "src/",
      {
        path: "README.md",
        glob: ["test/**/*.js"],
        ext: ["js"],
        fileType: ["source"],
        language: ["JavaScript"],
        fileIntent: ["production", "test"],
        excludeIntent: ["generated"],
        excludeDocs: true,
        excludeTests: false,
        hidden: true,
      },
      createDeps({ codeNavigationService: service }),
    );
    const calls = listFiles.mock.calls as unknown as Array<
      [
        {
          pathSelectors?: Array<{ kind: string; value: string }>;
          pathPrefix?: string;
          extensions?: string[];
          fileTypes?: string[];
          languages?: string[];
          fileIntents?: string[];
          excludeFileIntents?: string[];
          excludeDocFiles?: boolean;
          excludeTestFiles?: boolean;
          includeHidden?: boolean;
        },
      ]
    >;
    expect(calls[0]?.[0]).toMatchObject({
      pathSelectors: [
        { kind: "EXACT", value: "README.md" },
        { kind: "GLOB", value: "test/**/*.js" },
      ],
      pathPrefix: "src/",
      extensions: ["js"],
      fileTypes: ["source"],
      languages: ["JavaScript"],
      fileIntents: ["PRODUCTION", "TEST"],
      excludeFileIntents: ["GENERATED"],
      excludeDocFiles: true,
      excludeTestFiles: false,
      includeHidden: true,
    });
    writeSpy.mockRestore();
  });

  it("rejects a second positional in --repo-url mode", async () => {
    const errorSpy = spyOn(console, "error").mockImplementation(() => {});
    const exitSpy = spyOn(process, "exit").mockImplementation(() => {
      throw new Error("process.exit");
    });
    try {
      await pkgFilesAction(
        "lib/",
        "extra",
        { repoUrl: "https://github.com/x/y", gitRef: "main" },
        createDeps(),
      );
    } catch {
      /* expected */
    }
    expect(errorSpy.mock.calls[0]?.[0]).toMatch(/--repo-url mode/);
    errorSpy.mockRestore();
    exitSpy.mockRestore();
  });

  it.each([
    "rubygems:rails",
    "go:golang.org/x/text",
    "pub:path",
    "cargo:serde",
    "CARGO:serde@1.0.0",
    "cargo:",
    "cargo:serde@",
    "cargo :serde",
  ])("rejects package spec %s in --repo-url mode", async (spec) => {
    const errorSpy = spyOn(console, "error").mockImplementation(() => {});
    const exitSpy = spyOn(process, "exit").mockImplementation(() => {
      throw new Error("process.exit");
    });
    const listFiles = mock(() => Promise.resolve(defaultListFilesResult));
    try {
      await pkgFilesAction(
        spec,
        undefined,
        { repoUrl: "https://github.com/x/y", gitRef: "main" },
        createDeps({
          codeNavigationService: createMockCodeNavigationService({ listFiles }),
        }),
      );
    } catch {
      /* expected */
    }
    expect(errorSpy.mock.calls[0]?.[0]).toContain("looks like a package spec");
    expect(listFiles).not.toHaveBeenCalled();
    errorSpy.mockRestore();
    exitSpy.mockRestore();
  });

  it("emits the JSON envelope with --json", async () => {
    const logSpy = spyOn(console, "log").mockImplementation(() => {});
    await pkgFilesAction(
      "npm:express",
      undefined,
      { json: true },
      createDeps(),
    );
    const payload = JSON.parse(logSpy.mock.calls[0]?.[0] as string);
    expect(payload.registry).toBe("npm");
    expect(payload.name).toBe("express");
    expect(payload.total).toBe(2);
    expect(payload.files[0].path).toBe("src/index.js");
    logSpy.mockRestore();
  });

  it("preserves CLI auth remediation for service auth failures", async () => {
    const errorSpy = spyOn(console, "error").mockImplementation(() => {});
    const exitSpy = spyOn(process, "exit").mockImplementation(() => {
      throw new Error("process.exit");
    });
    const service = createMockCodeNavigationService({
      listFiles: mock(() => Promise.reject(new AuthenticationError())),
    });

    try {
      await pkgFilesAction(
        "npm:express",
        undefined,
        {},
        createDeps({ codeNavigationService: service }),
      );
    } catch {
      // expected
    }

    expect(errorSpy.mock.calls[0]?.[0]).toBe(
      "Authentication required. Run `githits login` to authenticate or set GITHITS_API_TOKEN.",
    );
    errorSpy.mockRestore();
    exitSpy.mockRestore();
  });

  it("preserves CLI auth remediation in JSON service auth failures", async () => {
    const errorSpy = spyOn(console, "error").mockImplementation(() => {});
    const exitSpy = spyOn(process, "exit").mockImplementation(() => {
      throw new Error("process.exit");
    });
    const service = createMockCodeNavigationService({
      listFiles: mock(() => Promise.reject(new AuthenticationError())),
    });

    try {
      await pkgFilesAction(
        "npm:express",
        undefined,
        { json: true },
        createDeps({ codeNavigationService: service }),
      );
    } catch {
      // expected
    }

    expect(JSON.parse(errorSpy.mock.calls[0]?.[0] as string)).toEqual({
      error: "Authentication required.",
      code: "AUTH_REQUIRED",
      retryable: false,
      details: { authSource: "local" },
    });
    errorSpy.mockRestore();
    exitSpy.mockRestore();
  });

  it("echoes advanced filters in the JSON envelope", async () => {
    const logSpy = spyOn(console, "log").mockImplementation(() => {});
    await pkgFilesAction(
      "npm:express",
      "src/",
      {
        path: "README.md",
        glob: ["test/**/*.js"],
        ext: ["js"],
        fileType: ["source"],
        language: ["JavaScript"],
        fileIntent: ["production", "test"],
        excludeIntent: ["generated"],
        excludeDocs: true,
        hidden: true,
        json: true,
      },
      createDeps(),
    );
    const payload = JSON.parse(logSpy.mock.calls[0]?.[0] as string);
    expect(payload.filter).toEqual({
      path: "README.md",
      pathPrefix: "src/",
      globs: ["test/**/*.js"],
      extensions: ["js"],
      fileTypes: ["source"],
      languages: ["JavaScript"],
      fileIntents: ["production", "test"],
      excludeFileIntents: ["generated"],
      excludeDocFiles: true,
      includeHidden: true,
    });
    logSpy.mockRestore();
  });

  it("sends waitTimeoutMs defaulting to DEFAULT_WAIT_TIMEOUT_MS (30000)", async () => {
    const listFiles = mock(() => Promise.resolve(defaultListFilesResult));
    const service = createMockCodeNavigationService({ listFiles });
    const writeSpy = spyOn(process.stdout, "write").mockImplementation(
      (() => true) as typeof process.stdout.write,
    );
    await pkgFilesAction(
      "npm:express",
      undefined,
      {},
      createDeps({ codeNavigationService: service }),
    );
    const calls = listFiles.mock.calls as unknown as Array<
      [{ waitTimeoutMs?: number }]
    >;
    expect(calls[0]?.[0]?.waitTimeoutMs).toBe(30000);
    writeSpy.mockRestore();
  });

  it("sends an explicit --wait value on the wire", async () => {
    const listFiles = mock(() => Promise.resolve(defaultListFilesResult));
    const service = createMockCodeNavigationService({ listFiles });
    const writeSpy = spyOn(process.stdout, "write").mockImplementation(
      (() => true) as typeof process.stdout.write,
    );
    await pkgFilesAction(
      "npm:express",
      undefined,
      { wait: "5000" },
      createDeps({ codeNavigationService: service }),
    );
    const calls = listFiles.mock.calls as unknown as Array<
      [{ waitTimeoutMs?: number }]
    >;
    expect(calls[0]?.[0]?.waitTimeoutMs).toBe(5000);
    writeSpy.mockRestore();
  });

  it.each([
    [
      "https://github.com/expressjs/express",
      "https://github.com/expressjs/express",
    ],
    [
      "git@gitlab.gnome.org:GNOME/pygobject",
      "https://gitlab.gnome.org/GNOME/pygobject",
    ],
  ])(
    "sends a structured HTTPS URL for --repo-url %s",
    async (input, expected) => {
      const listFiles = mock(() => Promise.resolve(defaultListFilesResult));
      const service = createMockCodeNavigationService({ listFiles });
      const writeSpy = spyOn(process.stdout, "write").mockImplementation(
        (() => true) as typeof process.stdout.write,
      );
      await pkgFilesAction(
        undefined,
        undefined,
        {
          repoUrl: input,
          gitRef: "main",
        },
        createDeps({ codeNavigationService: service }),
      );
      const calls = listFiles.mock.calls as unknown as Array<
        [{ target: { registry?: string; repoUrl?: string; gitRef?: string } }]
      >;
      expect(calls[0]?.[0]?.target.registry).toBeUndefined();
      expect(calls[0]?.[0]?.target.repoUrl).toBe(expected);
      expect(calls[0]?.[0]?.target.gitRef).toBe("main");
      writeSpy.mockRestore();
    },
  );

  it("rejects spec + --repo-url together", async () => {
    const errorSpy = spyOn(console, "error").mockImplementation(() => {});
    const exitSpy = spyOn(process, "exit").mockImplementation(() => {
      throw new Error("process.exit");
    });
    try {
      await pkgFilesAction(
        "npm:express",
        undefined,
        { repoUrl: "https://github.com/x/y", gitRef: "main" },
        createDeps(),
      );
    } catch {
      /* expected */
    }
    expect(errorSpy.mock.calls[0]?.[0]).toMatch(/not both/);
    errorSpy.mockRestore();
    exitSpy.mockRestore();
  });

  it("allows --repo-url without --git-ref for default-branch intent", async () => {
    const listFiles = mock(() => Promise.resolve(defaultListFilesResult));
    const service = createMockCodeNavigationService({ listFiles });
    const writeSpy = spyOn(process.stdout, "write").mockImplementation(
      (() => true) as typeof process.stdout.write,
    );

    await pkgFilesAction(
      undefined,
      undefined,
      { repoUrl: "https://github.com/x/y" },
      createDeps({ codeNavigationService: service }),
    );

    const calls = listFiles.mock.calls as unknown as Array<
      [{ target: { repoUrl?: string; gitRef?: string } }]
    >;
    expect(calls[0]?.[0]?.target.repoUrl).toBe("https://github.com/x/y");
    expect(calls[0]?.[0]?.target.gitRef).toBeUndefined();
    writeSpy.mockRestore();
  });

  it("rejects missing addressing entirely", async () => {
    const errorSpy = spyOn(console, "error").mockImplementation(() => {});
    const exitSpy = spyOn(process, "exit").mockImplementation(() => {
      throw new Error("process.exit");
    });
    try {
      await pkgFilesAction(undefined, undefined, {}, createDeps());
    } catch {
      /* expected */
    }
    expect(errorSpy.mock.calls[0]?.[0]).toMatch(/required/);
    errorSpy.mockRestore();
    exitSpy.mockRestore();
  });

  it("rejects --limit out of range", async () => {
    const errorSpy = spyOn(console, "error").mockImplementation(() => {});
    const exitSpy = spyOn(process, "exit").mockImplementation(() => {
      throw new Error("process.exit");
    });
    try {
      await pkgFilesAction(
        "npm:express",
        undefined,
        { limit: "1001" },
        createDeps(),
      );
    } catch {
      /* expected */
    }
    expect(errorSpy.mock.calls[0]?.[0]).toMatch(/1 and 1000/);
    errorSpy.mockRestore();
    exitSpy.mockRestore();
  });

  it.each([
    {
      name: "package spec",
      spec: "npm:express",
      options: {},
      requestedTarget: "npm:express",
    },
    {
      name: "repository URL",
      spec: undefined,
      options: { repoUrl: "https://github.com/acme/repo" },
      requestedTarget: "https://github.com/acme/repo",
    },
  ])(
    "includes the requested $name in no-metadata indexing errors",
    async ({ spec, options, requestedTarget }) => {
      const errorSpy = spyOn(console, "error").mockImplementation(() => {});
      const exitSpy = spyOn(process, "exit").mockImplementation(() => {
        throw new Error("process.exit");
      });
      const listFiles = mock(() =>
        Promise.reject(
          new CodeNavigationIndexingError(
            "Target is indexing.",
            "opaque_progress_id",
          ),
        ),
      );
      try {
        await pkgFilesAction(
          spec,
          undefined,
          options,
          createDeps({
            codeNavigationService: createMockCodeNavigationService({
              listFiles,
            }),
          }),
        );
      } catch {
        /* expected */
      }
      const output = errorSpy.mock.calls[0]?.[0] as string;
      expect(listFiles).toHaveBeenCalledTimes(1);
      expect(output).toContain(requestedTarget);
      expect(output).not.toContain("opaque_progress_id");
      errorSpy.mockRestore();
      exitSpy.mockRestore();
    },
  );

  it("enriches INDEXING error with indexing ref + indexed refs/versions", async () => {
    const errorSpy = spyOn(console, "error").mockImplementation(() => {});
    const exitSpy = spyOn(process, "exit").mockImplementation(() => {
      throw new Error("process.exit");
    });
    const service = createMockCodeNavigationService({
      listFiles: mock(() =>
        Promise.reject(
          new CodeNavigationIndexingError(
            "Target is indexing. Backend says this ref is queued.",
            "ref_xyz",
            [
              { version: "4.21.0", ref: "v4.21.0" },
              { version: "4.20.1", ref: "v4.20.1" },
            ],
            undefined,
            undefined,
            { lowerSeconds: 7, upperSeconds: 19, elapsedSeconds: 3 },
            "Backend says this ref is queued.",
          ),
        ),
      ),
    });
    try {
      await pkgFilesAction(
        "npm:express",
        undefined,
        {},
        createDeps({ codeNavigationService: service }),
      );
    } catch {
      /* expected */
    }
    const output = errorSpy.mock.calls[0]?.[0] as string;
    expect(output).toContain("Source is being indexed.");
    expect(output).not.toContain("ref_xyz");
    expect(output.match(/Backend says this ref is queued\./g)).toHaveLength(1);
    expect(output).toContain("estimated total: 7-19s, elapsed: 3s");
    expect(output).toContain(
      "Indexed alternatives: versions/refs 4.21.0, 4.20.1",
    );
    errorSpy.mockRestore();
    exitSpy.mockRestore();
  });

  it("routes NOT_FOUND through --json error envelope", async () => {
    const errorSpy = spyOn(console, "error").mockImplementation(() => {});
    const exitSpy = spyOn(process, "exit").mockImplementation(() => {
      throw new Error("process.exit");
    });
    const service = createMockCodeNavigationService({
      listFiles: mock(() =>
        Promise.reject(
          new CodeNavigationTargetNotFoundError("Package not found"),
        ),
      ),
    });
    try {
      await pkgFilesAction(
        "npm:ghost",
        undefined,
        { json: true },
        createDeps({ codeNavigationService: service }),
      );
    } catch {
      /* expected */
    }
    const payload = JSON.parse(errorSpy.mock.calls[0]?.[0] as string);
    expect(payload.code).toBe("NOT_FOUND");
    errorSpy.mockRestore();
    exitSpy.mockRestore();
  });
});

// Keep a failed output assertion from leaking console/process spies to other tests.
afterEach(() => mock.restore());

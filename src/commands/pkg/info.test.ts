import { describe, expect, it, mock, spyOn } from "bun:test";
import {
  AuthenticationError,
  PackageIntelligenceTargetNotFoundError,
} from "@githits/core-internal";
import { AuthRequiredError } from "@githits/mcp/internal";
import { Command } from "commander";
import {
  createMockPackageIntelligenceService,
  defaultPackageSummary,
} from "../../services/test-helpers.js";
import {
  type PkgInfoCommandDependencies,
  pkgInfoAction,
  registerPkgInfoCommand,
} from "./info.js";

describe("pkg info help", () => {
  it("describes latest and package-wide advisory evidence plus verbose metadata", () => {
    const command = registerPkgInfoCommand(new Command().command("pkg"));
    const rawHelp = command.helpInformation();
    const help = rawHelp.replace(/\s+/g, " ");

    expect(help).toContain(
      "Licensing JSON always contains the full selected assessment and evidence, independent of --verbose",
    );
    expect(help).toContain("separately expands lifecycle");
    expect(help).toContain("selected-release affected count");
    expect(help).toContain("package-wide advisory history count");
    expect(help).toContain("separate package-wide advisory");
    expect(help).toContain("published-version count");
    expect(help).toContain("download refresh date");
    expect(help).toContain("advisory history");
    expect(help).toContain("advisory history (all versions)");
    expect(help).toContain("history (all versions), and recent changes");
    expect(
      rawHelp
        .split("\n")
        .some((line) => line.trim() === "history (all versions),"),
    ).toBe(false);
    expect(help).toContain("githits pkg vulns <registry>:<name> --scope all");
  });
});

describe("pkgInfoAction", () => {
  const mcpUrl = "https://mcp.githits.com";

  function createDeps(
    overrides: Partial<PkgInfoCommandDependencies> = {},
  ): PkgInfoCommandDependencies {
    return {
      packageIntelligenceService: createMockPackageIntelligenceService(),
      codeNavigationUrl: "https://pkgseer.dev",
      hasValidToken: true,
      mcpUrl,
      ...overrides,
    };
  }

  it("renders the default terminal block via stdout.write", async () => {
    const packageSummary = mock(() => Promise.resolve(defaultPackageSummary));
    const service = createMockPackageIntelligenceService({ packageSummary });
    const writes: string[] = [];
    const writeSpy = spyOn(process.stdout, "write").mockImplementation(((
      chunk: string | Uint8Array,
    ) => {
      writes.push(
        typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk),
      );
      return true;
    }) as typeof process.stdout.write);

    await pkgInfoAction(
      "npm:express",
      {},
      createDeps({ packageIntelligenceService: service }),
    );

    const combined = writes.join("");
    expect(combined).toContain(
      "express @ 4.18.2 | License information unavailable",
    );
    expect(combined).toContain("Repository");
    expect(combined).toContain("63k stars, 14k forks, 123 issues");
    expect(combined).toContain("Vulnerabilities");
    expect(combined).not.toContain("advisory_scope");
    expect(combined).not.toContain("Install");
    const calls = packageSummary.mock.calls as unknown as Array<
      [{ includeVerboseFields: boolean }]
    >;
    expect(calls[0]?.[0]?.includeVerboseFields).toBe(false);
    writeSpy.mockRestore();
  });

  it("prints the lean JSON envelope when --json is provided", async () => {
    const packageSummary = mock(() => Promise.resolve(defaultPackageSummary));
    const service = createMockPackageIntelligenceService({ packageSummary });
    const logSpy = spyOn(console, "log").mockImplementation(() => {});

    await pkgInfoAction(
      "npm:express",
      { json: true },
      createDeps({ packageIntelligenceService: service }),
    );

    const output = logSpy.mock.calls[0]?.[0] as string;
    const payload = JSON.parse(output);
    expect(payload.name).toBe("express");
    expect(payload.registry).toBe("npm");
    expect(payload.version).toBe("4.18.2");
    expect(payload.versionCount).toBe(214);
    expect(payload.downloads.refreshedAt).toBe("2024-06-15");
    expect(payload.advisoryHistory).toMatchObject({ total: 5 });
    expect("install" in payload).toBe(false);
    expect("usage" in payload).toBe(false);
    const calls = packageSummary.mock.calls as unknown as Array<
      [{ includeVerboseFields: boolean }]
    >;
    expect(calls[0]?.[0]?.includeVerboseFields).toBe(true);
    logSpy.mockRestore();
  });

  it("requests verbose fields for --verbose text", async () => {
    const packageSummary = mock(() => Promise.resolve(defaultPackageSummary));
    const service = createMockPackageIntelligenceService({ packageSummary });
    const writes: string[] = [];
    const writeSpy = spyOn(process.stdout, "write").mockImplementation(((
      chunk: string | Uint8Array,
    ) => {
      writes.push(
        typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk),
      );
      return true;
    }) as typeof process.stdout.write);

    await pkgInfoAction(
      "npm:express",
      { verbose: true },
      createDeps({ packageIntelligenceService: service }),
    );

    expect(writes.join("")).toContain("214 published");
    expect(writes.join("")).toContain("refreshed 2024-06-15");
    const calls = packageSummary.mock.calls as unknown as Array<
      [{ includeVerboseFields: boolean }]
    >;
    expect(calls[0]?.[0]?.includeVerboseFields).toBe(true);
    writeSpy.mockRestore();
  });

  it("keeps package history evidence in output without an inline action", async () => {
    const summary = structuredClone(defaultPackageSummary);
    summary.security = {
      vulnerabilityCount: 0,
      allVulnerabilityCount: 5,
      hasCurrentVulnerabilities: false,
      recentVulnerabilities: [],
    };
    const service = createMockPackageIntelligenceService({
      packageSummary: mock(() => Promise.resolve(summary)),
    });
    const writes: string[] = [];
    const writeSpy = spyOn(process.stdout, "write").mockImplementation(((
      chunk: string | Uint8Array,
    ) => {
      writes.push(
        typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk),
      );
      return true;
    }) as typeof process.stdout.write);

    await pkgInfoAction(
      "npm:express",
      {},
      createDeps({ packageIntelligenceService: service }),
    );
    const output = writes.join("");
    expect(output).toContain("Latest: none affected");
    expect(output).toContain(
      "Native history: 5 known advisories across all versions",
    );
    expect(output).not.toContain("Inspect history");
    expect(output).not.toContain("advisory_scope");
    writeSpy.mockRestore();
  });

  it("rejects an empty selector — non-JSON path writes stderr and exits 1", async () => {
    const errorSpy = spyOn(console, "error").mockImplementation(() => {});
    const exitSpy = spyOn(process, "exit").mockImplementation(() => {
      throw new Error("process.exit");
    });

    try {
      await pkgInfoAction("npm:express@", {}, createDeps());
    } catch {
      // expected process.exit throw
    }

    const combined = errorSpy.mock.calls.map((c) => c[0]).join("\n");
    expect(combined).toContain('trailing "@" with no version');
    expect(exitSpy).toHaveBeenCalledWith(1);
    errorSpy.mockRestore();
    exitSpy.mockRestore();
  });

  it("rejects an empty selector — --json path emits the envelope to stderr", async () => {
    const errorSpy = spyOn(console, "error").mockImplementation(() => {});
    const exitSpy = spyOn(process, "exit").mockImplementation(() => {
      throw new Error("process.exit");
    });

    try {
      await pkgInfoAction("npm:express@", { json: true }, createDeps());
    } catch {
      // expected process.exit throw
    }

    const output = errorSpy.mock.calls[0]?.[0] as string;
    const payload = JSON.parse(output);
    expect(payload.code).toBe("INVALID_ARGUMENT");
    expect(payload.retryable).toBe(false);
    expect(payload.error).toContain('trailing "@" with no version');
    errorSpy.mockRestore();
    exitSpy.mockRestore();
  });

  it("classifies backend errors via mapPackageIntelligenceError", async () => {
    const errorSpy = spyOn(console, "error").mockImplementation(() => {});
    const exitSpy = spyOn(process, "exit").mockImplementation(() => {
      throw new Error("process.exit");
    });

    const service = createMockPackageIntelligenceService({
      packageSummary: mock(() =>
        Promise.reject(
          new PackageIntelligenceTargetNotFoundError(
            "Package 'npm:ghost' not found.",
          ),
        ),
      ),
    });

    try {
      await pkgInfoAction(
        "npm:ghost",
        {},
        createDeps({ packageIntelligenceService: service }),
      );
    } catch {
      // expected
    }

    expect(errorSpy.mock.calls[0]?.[0]).toBe("Package 'npm:ghost' not found.");
    errorSpy.mockRestore();
    exitSpy.mockRestore();
  });

  it("routes service classification through --json error envelope", async () => {
    const errorSpy = spyOn(console, "error").mockImplementation(() => {});
    const exitSpy = spyOn(process, "exit").mockImplementation(() => {
      throw new Error("process.exit");
    });

    const service = createMockPackageIntelligenceService({
      packageSummary: mock(() =>
        Promise.reject(
          new PackageIntelligenceTargetNotFoundError("Package not found"),
        ),
      ),
    });

    try {
      await pkgInfoAction(
        "npm:ghost",
        { json: true },
        createDeps({ packageIntelligenceService: service }),
      );
    } catch {
      // expected
    }

    const output = errorSpy.mock.calls[0]?.[0] as string;
    const payload = JSON.parse(output);
    expect(payload.code).toBe("NOT_FOUND");
    expect(payload.error).toBe("Package not found");
    errorSpy.mockRestore();
    exitSpy.mockRestore();
  });

  it("preserves CLI auth remediation for service auth failures", async () => {
    const errorSpy = spyOn(console, "error").mockImplementation(() => {});
    const exitSpy = spyOn(process, "exit").mockImplementation(() => {
      throw new Error("process.exit");
    });
    const service = createMockPackageIntelligenceService({
      packageSummary: mock(() => Promise.reject(new AuthenticationError())),
    });

    try {
      await pkgInfoAction(
        "npm:express",
        {},
        createDeps({ packageIntelligenceService: service }),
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
    const service = createMockPackageIntelligenceService({
      packageSummary: mock(() => Promise.reject(new AuthenticationError())),
    });

    try {
      await pkgInfoAction(
        "npm:express",
        { json: true },
        createDeps({ packageIntelligenceService: service }),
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

  it("preserves server auth rejection source in JSON service auth failures", async () => {
    const errorSpy = spyOn(console, "error").mockImplementation(() => {});
    const exitSpy = spyOn(process, "exit").mockImplementation(() => {
      throw new Error("process.exit");
    });
    const service = createMockPackageIntelligenceService({
      packageSummary: mock(() =>
        Promise.reject(
          new AuthenticationError(
            "GitHits could not accept the authentication token.",
            "server",
          ),
        ),
      ),
    });

    try {
      await pkgInfoAction(
        "npm:express",
        { json: true },
        createDeps({ packageIntelligenceService: service }),
      );
    } catch {
      // expected
    }

    expect(JSON.parse(errorSpy.mock.calls[0]?.[0] as string)).toEqual({
      error: "GitHits could not accept the authentication token.",
      code: "AUTH_REQUIRED",
      retryable: false,
      details: { authSource: "server" },
    });
    errorSpy.mockRestore();
    exitSpy.mockRestore();
  });

  it("throws AuthRequiredError before calling the service when unauthenticated", async () => {
    const logSpy = spyOn(console, "log").mockImplementation(() => {});
    const packageSummary = mock(() => Promise.resolve(defaultPackageSummary));
    const service = createMockPackageIntelligenceService({ packageSummary });

    await expect(
      pkgInfoAction(
        "npm:express",
        {},
        createDeps({
          packageIntelligenceService: service,
          hasValidToken: false,
        }),
      ),
    ).rejects.toThrow(AuthRequiredError);

    expect(packageSummary).not.toHaveBeenCalled();
    logSpy.mockRestore();
  });

  it("errors when pkgseer URL / service are missing", async () => {
    const errorSpy = spyOn(console, "error").mockImplementation(() => {});
    const exitSpy = spyOn(process, "exit").mockImplementation(() => {
      throw new Error("process.exit");
    });

    try {
      await pkgInfoAction(
        "npm:express",
        {},
        createDeps({
          packageIntelligenceService: undefined,
          codeNavigationUrl: undefined,
        }),
      );
    } catch {
      // expected
    }

    const combined = errorSpy.mock.calls.map((c) => String(c[0])).join("\n");
    expect(combined).toContain("Package intelligence is not configured");
    errorSpy.mockRestore();
    exitSpy.mockRestore();
  });
});

for (const mode of [
  "github",
  "provenance",
  "both",
  "security",
  "history",
] as const) {
  it.each([false, true])(
    `prints useful ${mode} partial summary with exit1 for json=%s`,
    async (json) => {
      const summary = structuredClone(defaultPackageSummary);
      const facts = {
        code: "RATE_LIMITED" as const,
        retryable: true,
        rateLimitScope: "repository_provider" as const,
        tokenSource: "app" as const,
        retryAfterMs: 1501,
        retryAfterSeconds: 1.501,
      };
      if (mode === "github" || mode === "both") {
        delete summary.package.githubRepository;
        summary.package.githubRepositoryError = {
          ...facts,
          message: "GitHub metadata temporarily unavailable (RATE_LIMITED).",
        };
      }
      if (mode === "provenance" || mode === "both") {
        delete summary.package.registryRepository;
        summary.package.registryRepositoryError = {
          ...facts,
          message:
            "Registry provenance and lifecycle warnings temporarily unavailable (RATE_LIMITED).",
        };
      }
      if (mode === "security") {
        delete summary.security!.vulnerabilityCount;
        summary.securityError = {
          ...facts,
          message:
            "Selected-release vulnerability assessment temporarily unavailable (RATE_LIMITED).",
        };
      }
      if (mode === "history") {
        delete summary.security!.allVulnerabilityCount;
        summary.advisoryHistoryError = {
          ...facts,
          message:
            "Native advisory history temporarily unavailable (RATE_LIMITED).",
        };
      }
      const packageSummary = mock(async () => summary);
      const stdout: string[] = [];
      const write = spyOn(process.stdout, "write").mockImplementation(((
        chunk: string,
      ) => {
        stdout.push(String(chunk));
        return true;
      }) as typeof process.stdout.write);
      const log = spyOn(console, "log").mockImplementation((value) => {
        stdout.push(String(value));
      });
      const error = spyOn(console, "error").mockImplementation(() => {});
      const previous = process.exitCode;
      try {
        process.exitCode = 0;
        await pkgInfoAction(
          "npm:express",
          { json },
          {
            packageIntelligenceService: createMockPackageIntelligenceService({
              packageSummary,
            }),
            codeNavigationUrl: "https://pkgseer.example",
            hasValidToken: true,
            mcpUrl: "https://mcp.example",
          },
        );
        expect(process.exitCode).toBe(1);
        expect(packageSummary).toHaveBeenCalledTimes(1);
        expect(error).not.toHaveBeenCalled();
        const text = stdout.join("");
        if (mode === "security") {
          const payload = json ? JSON.parse(text) : undefined;
          if (payload) {
            expect(payload.vulnerabilities).toBeUndefined();
            expect(payload.securityError).toEqual(summary.securityError);
            expect(payload.advisoryHistory.total).toBe(5);
          } else expect(text).toContain("Latest: unavailable");
        }
        if (mode === "history") {
          if (json) {
            const payload = JSON.parse(text);
            expect(payload.vulnerabilities.total).toBe(5);
            expect(payload.advisoryHistory).toBeUndefined();
            expect(payload.advisoryHistoryError).toEqual(
              summary.advisoryHistoryError,
            );
          } else expect(text).toContain("Native history: unavailable");
        }

        if (json) {
          expect(JSON.parse(text)).toMatchObject({
            name: "express",
            version: "4.18.2",
            ...(mode === "github" || mode === "both"
              ? { githubError: summary.package.githubRepositoryError }
              : {}),
            ...(mode === "provenance" || mode === "both"
              ? { provenanceError: summary.package.registryRepositoryError }
              : {}),
          });
        } else {
          expect(text).toContain(
            "express @ 4.18.2 | License information unavailable",
          );
          expect(text.replace(/\s+/g, " ")).toContain(
            "Try again in 2 seconds.",
          );
        }
      } finally {
        process.exitCode = previous ?? 0;
        write.mockRestore();
        log.mockRestore();
        error.mockRestore();
      }
    },
  );
}

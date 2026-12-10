import { afterEach, describe, expect, it, mock, spyOn } from "bun:test";
import {
  InvalidPackageSpecError,
  PACKAGE_UPGRADE_REVIEW_MAX_PACKAGES,
} from "@githits/mcp/internal";
import { Command } from "commander";
import { createMockPackageIntelligenceService } from "../../services/test-helpers.js";
import {
  parseUpgradeReviewPackageOption,
  pkgUpgradeReviewAction,
  registerPkgUpgradeReviewCommand,
} from "./upgrade-review.js";

const originalStdoutWrite = process.stdout.write;
const originalStdoutColumnsDescriptor = Object.getOwnPropertyDescriptor(
  process.stdout,
  "columns",
);

afterEach(() => {
  process.stdout.write = originalStdoutWrite;
  restoreProperty(process.stdout, "columns", originalStdoutColumnsDescriptor);
});

function restoreProperty(
  target: object,
  property: string,
  descriptor: PropertyDescriptor | undefined,
): void {
  if (descriptor) {
    Object.defineProperty(target, property, descriptor);
  } else {
    Reflect.deleteProperty(target, property);
  }
}

describe("parseUpgradeReviewPackageOption", () => {
  it("accepts shell-safe double-dot package ranges", () => {
    expect(parseUpgradeReviewPackageOption("npm:zod@4.3.6..4.4.3")).toEqual({
      registry: "npm",
      packageName: "zod",
      currentVersion: "4.3.6",
      targetVersion: "4.4.3",
    });
  });

  it("rejects legacy arrow package ranges with replacement guidance", () => {
    expect(() =>
      parseUpgradeReviewPackageOption("npm:@scope/pkg@1.2.3->1.3.0"),
    ).toThrow("The '->' delimiter is not supported");
    expect(() =>
      parseUpgradeReviewPackageOption("npm:@scope/pkg@1.2.3->1.3.0"),
    ).toThrow("<registry>:<name>@<current>..<target>");
  });

  it("preserves delimiter-like package names in batch ranges", () => {
    expect(
      parseUpgradeReviewPackageOption(
        "npm:@scope/pkg..legacy->compat@1.2.3..1.3.0",
      ),
    ).toEqual({
      registry: "npm",
      packageName: "@scope/pkg..legacy->compat",
      currentVersion: "1.2.3",
      targetVersion: "1.3.0",
    });
  });

  it("rejects mixed legacy and double-dot range delimiters", () => {
    for (const spec of [
      "npm:foo@1.0.0->2.0.0..3.0.0",
      "npm:foo@1.0.0..2.0.0->3.0.0",
    ]) {
      expect(() => parseUpgradeReviewPackageOption(spec)).toThrow(
        "The '->' delimiter is not supported",
      );
    }
  });

  it("rejects adjacent dots in a batch range suffix", () => {
    expect(() =>
      parseUpgradeReviewPackageOption("npm:foo@1.0.0...2.0.0"),
    ).toThrow(InvalidPackageSpecError);
  });
});

describe("pkg upgrade-review help", () => {
  it("advertises the maximum batch size", () => {
    const command = registerPkgUpgradeReviewCommand(
      new Command().command("pkg"),
    );
    const help = command.helpInformation().replace(/\s+/g, " ");

    expect(help).toContain("at most 30 upgrades");
    expect(help).toContain("maximum 30");
    expect(help).toContain("Use classified statements as a starting point");
    expect(help).toContain("pkg changelog and code diff");
  });

  it("advertises positional single-package ranges", () => {
    const command = registerPkgUpgradeReviewCommand(
      new Command().command("pkg"),
    );
    const help = command.helpInformation().replace(/\s+/g, " ");

    expect(help).toContain("githits pkg upgrade-review npm:zod@4.3.6..4.4.3");
    expect(help).toContain(
      "githits pkg upgrade-review npm:zod@4.3.6 --to 4.4.3",
    );
    expect(help).toContain("Single package range:");
    expect(help).toContain("Single package with separate target:");
    expect(help).toContain(
      "use a .. range for an inline target or --to for a separate target",
    );
    expect(help).toContain(
      "--package npm:zod@4.3.6..4.4.3 --package npm:lint-staged@16.2.7..16.4.0",
    );
    expect(help).not.toContain("->");
  });
});

describe("pkgUpgradeReviewAction", () => {
  it.each([
    ["single text", "npm:express@4.18.0", { to: "5.0.0" }, "text", undefined],
    [
      "verbose single",
      "npm:express@4.18.0",
      { to: "5.0.0", verbose: true, changes: "  AcTiOnAbLe  " },
      "text",
      ["MUST_ACT"],
    ],
    [
      "batch triage",
      undefined,
      {
        package: ["npm:express@4.18.0..5.0.0", "npm:lodash@4.0.0..5.0.0"],
        changes: "important",
      },
      "triage",
      ["MUST_ACT", "SHOULD_KNOW"],
    ],
    [
      "verbose batch",
      undefined,
      {
        package: ["npm:express@4.18.0..5.0.0", "npm:lodash@4.0.0..5.0.0"],
        verbose: true,
        changes: "all",
      },
      "text",
      undefined,
    ],
    [
      "batch JSON",
      undefined,
      {
        package: ["npm:express@4.18.0..5.0.0", "npm:lodash@4.0.0..5.0.0"],
        json: true,
        changes: "   ",
      },
      "json",
      undefined,
    ],
    [
      "single JSON",
      "npm:express@4.18.0",
      { to: "5.0.0", json: true, changes: "all" },
      "json",
      undefined,
    ],
  ] as const)(
    "selects upgrade changelog host projection: %s",
    async (_case, spec, options, changelogView, statementTiers) => {
      process.stdout.write = (() => true) as typeof process.stdout.write;
      const service = createMockPackageIntelligenceService();

      if (_case === "single text") {
        const help = registerPkgUpgradeReviewCommand(
          new Command().command("pkg"),
        )
          .helpInformation()
          .replace(/\s+/g, " ");
        expect(help).toContain("--changes <view>");
        expect(help).toContain("actionable, important, all");
        expect(help).toContain("default: focused");
      }

      const mutableOptions =
        "package" in options
          ? { ...options, package: [...options.package] }
          : options;

      await pkgUpgradeReviewAction(spec, mutableOptions, {
        packageIntelligenceService: service,
        codeNavigationUrl: "https://pkgseer.dev",
        hasValidToken: true,
        mcpUrl: "https://mcp.githits.com",
      });

      expect(service.packageUpgradeReview).toHaveBeenCalledWith(
        expect.objectContaining({ changelogView, statementTiers }),
      );
    },
  );

  it("accepts a scoped positional double-dot range", async () => {
    const service = createMockPackageIntelligenceService();
    process.stdout.write = (() => true) as typeof process.stdout.write;

    await pkgUpgradeReviewAction(
      "npm:@scope/pkg@1.2.3..1.3.0",
      { json: true },
      {
        packageIntelligenceService: service,
        codeNavigationUrl: "https://pkgseer.dev",
        hasValidToken: true,
        mcpUrl: "https://mcp.githits.com",
      },
    );

    expect(service.packageUpgradeReview).toHaveBeenCalledWith(
      expect.objectContaining({
        packages: [
          {
            registry: "NPM",
            name: "@scope/pkg",
            currentVersion: "1.2.3",
            targetVersion: "1.3.0",
          },
        ],
      }),
    );
  });

  it("rejects a legacy positional arrow range with replacement guidance", async () => {
    for (const spec of [
      "npm:@scope/pkg@1.2.3->1.3.0",
      "npm:foo@1.0.0->2.0.0..3.0.0",
      "npm:foo@1.0.0..2.0.0->3.0.0",
    ]) {
      const service = createMockPackageIntelligenceService();
      const output = await expectActionError(spec, { json: true }, service);

      expect(service.packageUpgradeReview).not.toHaveBeenCalled();
      expect(output).toMatchObject({ code: "INVALID_ARGUMENT" });
      expect(output.error).toContain("The '->' delimiter is not supported");
      expect(output.error).toContain("<registry>:<name>@<current>..<target>");
    }
  });

  it("preserves delimiter-like package names with --to", async () => {
    const service = createMockPackageIntelligenceService();
    process.stdout.write = (() => true) as typeof process.stdout.write;

    await pkgUpgradeReviewAction(
      "npm:@scope/pkg..legacy->compat@1.2.3",
      { to: "1.3.0", json: true },
      {
        packageIntelligenceService: service,
        codeNavigationUrl: "https://pkgseer.dev",
        hasValidToken: true,
        mcpUrl: "https://mcp.githits.com",
      },
    );

    expect(service.packageUpgradeReview).toHaveBeenCalledWith(
      expect.objectContaining({
        packages: [
          {
            registry: "NPM",
            name: "@scope/pkg..legacy->compat",
            currentVersion: "1.2.3",
            targetVersion: "1.3.0",
          },
        ],
      }),
    );
  });

  it.each([
    [
      "matching HTTPX coordinate",
      "pypi:httpx@0.27.2",
      "pypi:httpx@0.28.1",
      {
        registry: "PYPI",
        name: "httpx",
        currentVersion: "0.27.2",
        targetVersion: "0.28.1",
      },
    ],
    [
      "Cargo registry alias",
      "cargo:serde@1.0.0",
      "crates:serde@1.1.0",
      {
        registry: "CRATES",
        name: "serde",
        currentVersion: "1.0.0",
        targetVersion: "1.1.0",
      },
    ],
    [
      "scoped npm package",
      "npm:@scope/pkg@1.0.0",
      "npm:@scope/pkg@2.0.0",
      {
        registry: "NPM",
        name: "@scope/pkg",
        currentVersion: "1.0.0",
        targetVersion: "2.0.0",
      },
    ],
    [
      "Maven group and artifact",
      "maven:org.example:artifact@1.0.0",
      "maven:org.example:artifact@1.1.0",
      {
        registry: "MAVEN",
        name: "org.example:artifact",
        currentVersion: "1.0.0",
        targetVersion: "1.1.0",
      },
    ],
    [
      "Go module versions",
      "go:example.com/mod@1.0.0",
      "go:example.com/mod@1.1.0",
      {
        registry: "GO",
        name: "example.com/mod",
        currentVersion: "v1.0.0",
        targetVersion: "v1.1.0",
      },
    ],
  ] as const)(
    "normalizes a matching qualified --to for %s",
    async (_case, spec, to, expectedPackage) => {
      process.stdout.write = (() => true) as typeof process.stdout.write;
      const service = createMockPackageIntelligenceService();

      await pkgUpgradeReviewAction(
        spec,
        { to, json: true },
        {
          packageIntelligenceService: service,
          codeNavigationUrl: "https://pkgseer.dev",
          hasValidToken: true,
          mcpUrl: "https://mcp.githits.com",
        },
      );

      expect(service.packageUpgradeReview).toHaveBeenCalledWith(
        expect.objectContaining({ packages: [expectedPackage] }),
      );
    },
  );

  it.each([
    ["different package", "pypi:starlette@0.28.1", "pypi:httpx"],
    ["different registry", "npm:httpx@0.28.1", "pypi:httpx"],
    ["unknown registry", "unknown:httpx@0.28.1", "pypi:httpx"],
    ["missing target version", "pypi:httpx", "pypi:httpx"],
  ])("rejects a qualified --to with %s", async (_case, to, expected) => {
    const service = createMockPackageIntelligenceService();
    const output = await expectActionError(
      "pypi:httpx@0.27.2",
      { to, json: true },
      service,
    );

    expect(service.packageUpgradeReview).not.toHaveBeenCalled();
    expect(output.code).toBe("INVALID_ARGUMENT");
    expect(output.error).toContain("Invalid --to");
    expect(output.error).toContain(`${expected}@<target>`);
    expect(output.error).toContain("bare version");
  });

  it.each([
    ["without a positional package", undefined, {}],
    [
      "with a package batch",
      undefined,
      { package: ["pypi:httpx@0.27.2..0.28.1"] },
    ],
  ] as const)("rejects --to %s", async (_case, spec, options) => {
    const service = createMockPackageIntelligenceService();
    const actionOptions: Parameters<typeof pkgUpgradeReviewAction>[1] = {
      ...options,
      package: "package" in options ? [...options.package] : undefined,
      to: "0.28.1",
      json: true,
    };
    const output = await expectActionError(spec, actionOptions, service);

    expect(service.packageUpgradeReview).not.toHaveBeenCalled();
    expect(output.code).toBe("INVALID_ARGUMENT");
    expect(output.error).toContain("--to requires a positional package spec");
  });

  it("rejects a positional range combined with --to", async () => {
    const service = createMockPackageIntelligenceService();
    const output = await expectActionError(
      "npm:@scope/pkg@1.2.3..1.3.0",
      { to: "1.4.0", json: true },
      service,
    );

    expect(service.packageUpgradeReview).not.toHaveBeenCalled();
    expect(output).toMatchObject({ code: "INVALID_ARGUMENT" });
    expect(output.error).toContain("already contains the target version");
    expect(output.error).toContain("npm:@scope/pkg@1.2.3..1.3.0' without --to");
    expect(output.error).toContain("'npm:@scope/pkg@1.2.3' --to '1.3.0'");
  });

  it.each([
    ["npm:express@5.0.0", { to: "v5.2.1" }, "Invalid --to 'v5.2.1'"],
    [
      "npm:express@5.0.0..v5.2.1",
      {},
      "Invalid target version in <spec> 'v5.2.1'",
    ],
    [
      undefined,
      { package: ["npm:express@v5.0.0..5.2.1"] },
      "Invalid current version in --package 'v5.0.0'",
    ],
  ] satisfies Array<
    [string | undefined, Parameters<typeof pkgUpgradeReviewAction>[1], string]
  >)(
    "names the CLI argument containing an invalid version (%s)",
    async (spec, options, expected) => {
      const service = createMockPackageIntelligenceService();
      const output = await expectActionError(
        spec,
        { ...options, json: true },
        service,
      );

      expect(service.packageUpgradeReview).not.toHaveBeenCalled();
      expect(output.code).toBe("INVALID_ARGUMENT");
      expect(output.error).toStartWith(expected);
    },
  );

  it("rejects malformed positional range intent", async () => {
    const cases = [
      "npm:@scope/pkg@1.2.3..",
      "npm:foo@1.0.0...2.0.0",
      "npm:@scope/pkg@1.2.3..1.3.0..1.4.0",
      "npm:@scope/pkg@..1.3.0",
    ];

    for (const spec of cases) {
      const service = createMockPackageIntelligenceService();
      const output = await expectActionError(spec, { json: true }, service);

      expect(service.packageUpgradeReview).not.toHaveBeenCalled();
      expect(output).toMatchObject({ code: "INVALID_ARGUMENT" });
      expect(output.error).toContain("Expected <registry>:<name>@<current>");
      expect(output.error).not.toContain("--package");
      expect(output.error).not.toContain('trailing "@"');
    }
  });

  it("rejects positional input combined with --package", async () => {
    const service = createMockPackageIntelligenceService();
    const output = await expectActionError(
      "npm:@scope/pkg@1.2.3..1.3.0",
      {
        package: ["npm:other@2.0.0..2.1.0"],
        json: true,
      },
      service,
    );

    expect(service.packageUpgradeReview).not.toHaveBeenCalled();
    expect(output).toMatchObject({ code: "INVALID_ARGUMENT" });
    expect(output.error).toContain("positional <spec>@<current> --to <target>");
    expect(output.error).toContain("positional <spec>@<current>..<target>");
    expect(output.error).toContain("repeatable --package entries");
    expect(output.error).toContain("Choose one form.");
  });

  it("rejects over-cap batches before calling the service", async () => {
    const packageUpgradeReview = mock(() =>
      Promise.reject(new Error("service must not be called")),
    );
    const errorSpy = spyOn(console, "error").mockImplementation(() => {});
    const exitSpy = spyOn(process, "exit").mockImplementation(() => {
      throw new Error("process.exit");
    });

    try {
      await expect(
        pkgUpgradeReviewAction(
          undefined,
          {
            package: Array.from(
              { length: PACKAGE_UPGRADE_REVIEW_MAX_PACKAGES + 1 },
              (_, index) => `npm:package-${index}@1.0.0..1.0.1`,
            ),
          },
          {
            packageIntelligenceService: createMockPackageIntelligenceService({
              packageUpgradeReview: packageUpgradeReview as never,
            }),
            codeNavigationUrl: "https://pkgseer.dev",
            hasValidToken: true,
            mcpUrl: "https://mcp.githits.com",
          },
        ),
      ).rejects.toThrow("process.exit");

      expect(packageUpgradeReview).not.toHaveBeenCalled();
      expect(errorSpy).toHaveBeenCalledWith(
        expect.stringContaining("packages[] must contain at most 30 upgrades."),
      );
    } finally {
      errorSpy.mockRestore();
      exitSpy.mockRestore();
    }
  });

  it("writes JSON through stdout.write instead of console.log", async () => {
    let output = "";
    process.stdout.write = ((chunk: string | Uint8Array) => {
      output += chunk.toString();
      return true;
    }) as typeof process.stdout.write;
    const consoleLog = mock(() => undefined);
    const originalConsoleLog = console.log;
    console.log = consoleLog as typeof console.log;
    try {
      await pkgUpgradeReviewAction(
        "npm:express@5.0.0",
        { to: "5.2.1", json: true, transitiveSecurity: false },
        {
          packageIntelligenceService: createMockPackageIntelligenceService(),
          codeNavigationUrl: "https://pkgseer.dev",
          hasValidToken: true,
          mcpUrl: "https://mcp.githits.com",
        },
      );
    } finally {
      console.log = originalConsoleLog;
    }

    expect(consoleLog).not.toHaveBeenCalled();
    expect(JSON.parse(output).summary.total).toBe(1);
    expect(output.endsWith("\n")).toBe(true);
  });

  it("passes the terminal width to the shared human-readable formatter", async () => {
    let output = "";
    Object.defineProperty(process.stdout, "columns", {
      configurable: true,
      writable: true,
      value: 30,
    });
    process.stdout.write = ((chunk: string | Uint8Array) => {
      output += chunk.toString();
      return true;
    }) as typeof process.stdout.write;

    await pkgUpgradeReviewAction(
      "npm:express@5.0.0",
      { to: "5.2.1", transitiveSecurity: false },
      {
        packageIntelligenceService: createMockPackageIntelligenceService(),
        codeNavigationUrl: "https://pkgseer.dev",
        hasValidToken: true,
        mcpUrl: "https://mcp.githits.com",
      },
    );

    expect(output).toStartWith("Upgrade review - 1 package");
    expect(output).toContain("\n          affected | 0 fixed |");
    expect(output).not.toContain("pkg_upgrade_review");
  });
});

async function expectActionError(
  spec: string | undefined,
  options: Parameters<typeof pkgUpgradeReviewAction>[1],
  service: ReturnType<typeof createMockPackageIntelligenceService>,
): Promise<{ error: string; code: string }> {
  const errorSpy = spyOn(console, "error").mockImplementation(() => {});
  const exitSpy = spyOn(process, "exit").mockImplementation(() => {
    throw new Error("process.exit");
  });

  try {
    await expect(
      pkgUpgradeReviewAction(spec, options, {
        packageIntelligenceService: service,
        codeNavigationUrl: "https://pkgseer.dev",
        hasValidToken: true,
        mcpUrl: "https://mcp.githits.com",
      }),
    ).rejects.toThrow("process.exit");
    const payload = errorSpy.mock.calls[0]?.[0];
    expect(typeof payload).toBe("string");
    return JSON.parse(payload as string) as { error: string; code: string };
  } finally {
    errorSpy.mockRestore();
    exitSpy.mockRestore();
  }
}

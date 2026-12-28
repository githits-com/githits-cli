import { describe, expect, it } from "bun:test";
import type { PackageSummary } from "@githits/core-internal";
import { defaultPackageSummary } from "../services/test-helpers.js";
import { colors } from "./colors.js";
import {
  buildPackageSummarySuccessPayload,
  formatPackageSummaryTerminal,
  type LeanVulnerability,
  severityLabel,
} from "./package-summary-response.js";
import { terminalWidth } from "./terminal-width.js";

const FIXED_NOW = new Date("2024-06-01T12:00:00Z");

function happyFixture(): PackageSummary {
  return structuredClone(defaultPackageSummary);
}

function getVulnerabilityLines(output: string): string[] {
  const lines = output.trimEnd().split("\n");
  const start = lines.findIndex((line) => line.startsWith("Vulnerabilities"));
  if (start < 0) return [];
  const continuationPrefix = " ".repeat("Vulnerabilities".length + 2);
  const first = lines[start];
  if (first === undefined) return [];
  const result: string[] = [first];
  for (const line of lines.slice(start + 1)) {
    if (!line.startsWith(continuationPrefix)) break;
    result.push(line);
  }
  return result;
}

function vulnerabilityText(output: string): string {
  const lines = getVulnerabilityLines(output);
  if (lines.length === 0) return "";
  const first = lines[0];
  if (first === undefined) return "";
  const valuePrefix = `${"Vulnerabilities"}  `;
  return [
    first.slice(valuePrefix.length),
    ...lines.slice(1).map((line) => line.trim()),
  ].join(" ");
}

function displayWidth(line: string): number {
  return terminalWidth(line.replace(ANSI_SGR_PATTERN, ""));
}

const ESC = String.fromCharCode(0x1b);
const ANSI_SGR_PATTERN = new RegExp(`${ESC}\\[[0-9;]*m`, "g");

describe("buildPackageSummarySuccessPayload — happy path", () => {
  it("includes every top-level section when the fixture is fully populated", () => {
    const payload = buildPackageSummarySuccessPayload(defaultPackageSummary);
    expect(payload.registry).toBe("npm");
    expect(payload.name).toBe("express");
    expect(payload.version).toBe("4.18.2");
    expect(payload.description).toContain("Fast");
    expect(payload.license).toBe("MIT");
    expect(payload.homepage).toBe("https://expressjs.com");
    expect(payload.repository).toBe("https://github.com/expressjs/express");
    expect(payload.publishedAt).toBe("2023-05-28");
    expect(payload.versionCount).toBe(214);
    expect(payload.downloads?.lastMonth).toBe(86_000_000);
    expect(payload.downloads?.refreshedAt).toBe("2024-06-15");
    expect(payload.github?.stars).toBe(63_400);
    expect("install" in payload).toBe(false);
    expect("usage" in payload).toBe(false);
    expect(payload.vulnerabilities?.total).toBe(5);
    expect(payload.vulnerabilities?.affectsLatest).toBe(true);
    expect(payload.advisoryHistory).toMatchObject({ total: 5 });
    expect(payload.vulnerabilities?.recent?.[0]?.severityLabel).toBe("high");
    expect(payload.recentChanges?.length).toBe(3);
  });

  it("lowercases the registry value", () => {
    const fixture = happyFixture();
    fixture.package.registry = "NPM";
    expect(buildPackageSummarySuccessPayload(fixture).registry).toBe("npm");
  });
});

describe("buildPackageSummarySuccessPayload — omission rules", () => {
  it("omits description/license/homepage/repository/publishedAt when null", () => {
    const fixture = happyFixture();
    fixture.package.description = undefined;
    fixture.package.license = undefined;
    fixture.package.homepage = undefined;
    fixture.package.repositoryUrl = undefined;
    fixture.package.publishedAt = undefined;
    const payload = buildPackageSummarySuccessPayload(fixture);
    expect(payload.description).toBeUndefined();
    expect(payload.license).toBeUndefined();
    expect(payload.homepage).toBeUndefined();
    expect(payload.repository).toBeUndefined();
    expect(payload.publishedAt).toBeUndefined();
  });

  it("omits downloads block when both lastMonth and total are undefined", () => {
    const fixture = happyFixture();
    fixture.package.downloadsLastMonth = undefined;
    fixture.package.downloadsTotal = undefined;
    fixture.package.downloadsRefreshedAt = undefined;
    const payload = buildPackageSummarySuccessPayload(fixture);
    expect(payload.downloads).toBeUndefined();
  });

  it("keeps downloads partial-object when only one leaf is populated", () => {
    const fixture = happyFixture();
    fixture.package.downloadsTotal = undefined;
    fixture.package.downloadsRefreshedAt = undefined;
    const payload = buildPackageSummarySuccessPayload(fixture);
    expect(payload.downloads).toEqual({ lastMonth: 86_000_000 });
  });

  it("omits github block entirely when the fixture has no github data", () => {
    const fixture = happyFixture();
    fixture.package.githubRepository = undefined;
    const payload = buildPackageSummarySuccessPayload(fixture);
    expect(payload.github).toBeUndefined();
  });

  it("keeps repository read and availability values unchanged, including unknown ones", () => {
    const fixture = happyFixture();
    const facts = {
      observedAt: "2026-10-07T10:50:23.206841Z",
      availability: "A_FUTURE_STATUS",
      availabilityCheckedAt: "2026-12-26T02:03:57.975680Z",
    };
    Object.assign(fixture.package.githubRepository ?? {}, facts);
    expect(buildPackageSummarySuccessPayload(fixture).github).toMatchObject(
      facts,
    );
    expect(
      buildPackageSummarySuccessPayload(happyFixture()).github,
    ).not.toHaveProperty("availability");
  });

  it("omits github.topics when empty array", () => {
    const fixture = happyFixture();
    if (fixture.package.githubRepository) {
      fixture.package.githubRepository.topics = [];
    }
    const payload = buildPackageSummarySuccessPayload(fixture);
    expect(payload.github?.topics).toBeUndefined();
  });

  it("keeps vulnerabilities block when total is 0", () => {
    const fixture = happyFixture();
    fixture.package.versionCount = 0;
    fixture.security = {
      vulnerabilityCount: 0,
      allVulnerabilityCount: 0,
      hasCurrentVulnerabilities: false,
      recentVulnerabilities: [],
    };
    const payload = buildPackageSummarySuccessPayload(fixture);
    expect(payload.vulnerabilities).toEqual({
      total: 0,
      affectsLatest: false,
    });
    expect(payload.versionCount).toBe(0);
    expect(payload.advisoryHistory).toEqual({ total: 0 });
  });

  it("omits vulnerabilities block when vulnerabilityCount is null/missing", () => {
    const fixture = happyFixture();
    fixture.security = {
      vulnerabilityCount: undefined,
      allVulnerabilityCount: 5,
      hasCurrentVulnerabilities: false,
      recentVulnerabilities: [],
    };
    expect(
      buildPackageSummarySuccessPayload(fixture).vulnerabilities,
    ).toBeUndefined();
    expect(
      buildPackageSummarySuccessPayload(fixture).advisoryHistory,
    ).toBeDefined();

    fixture.security = undefined;
    expect(
      buildPackageSummarySuccessPayload(fixture).vulnerabilities,
    ).toBeUndefined();
    expect(
      buildPackageSummarySuccessPayload(fixture).advisoryHistory,
    ).toBeUndefined();
  });

  it("keeps total+affectsLatest when total > 0 but recent list is empty", () => {
    const fixture = happyFixture();
    fixture.security = {
      vulnerabilityCount: 3,
      allVulnerabilityCount: 3,
      hasCurrentVulnerabilities: true,
      recentVulnerabilities: [],
    };
    const payload = buildPackageSummarySuccessPayload(fixture);
    expect(payload.vulnerabilities?.total).toBe(3);
    expect(payload.vulnerabilities?.affectsLatest).toBe(true);
    expect(payload.vulnerabilities?.recent).toBeUndefined();
  });

  it("drops recentChanges entries with null version but preserves backend order", () => {
    const fixture = happyFixture();
    fixture.latestChangelogs = [
      { version: undefined, body: "mystery" },
      { version: "2.0.0", body: "second" },
      { version: "1.0.0", body: "first" },
    ];
    const payload = buildPackageSummarySuccessPayload(fixture);
    expect(payload.recentChanges?.map((e) => e.version)).toEqual([
      "2.0.0",
      "1.0.0",
    ]);
  });

  it("omits recentChanges entirely when all entries have null version", () => {
    const fixture = happyFixture();
    fixture.latestChangelogs = [
      { version: undefined },
      { version: undefined },
      { version: undefined },
    ];
    const payload = buildPackageSummarySuccessPayload(fixture);
    expect(payload.recentChanges).toBeUndefined();
  });

  it("derives summary from body's first non-empty line (120-char trim)", () => {
    const fixture = happyFixture();
    const longBody = "A".repeat(200);
    fixture.latestChangelogs = [
      {
        version: "1.0.0",
        body: longBody,
      },
    ];
    const summary =
      buildPackageSummarySuccessPayload(fixture).recentChanges?.[0]?.summary;
    expect(summary).toBeDefined();
    expect(summary?.length).toBeLessThanOrEqual(120);
    expect(summary?.endsWith("...")).toBe(true);
  });
});

describe("buildPackageSummarySuccessPayload — data transformations", () => {
  it("converts publishedAt to UTC YYYY-MM-DD", () => {
    const fixture = happyFixture();
    // 23:59 UTC still falls on the stated date.
    fixture.package.publishedAt = "2024-05-10T23:59:00Z";
    const payload = buildPackageSummarySuccessPayload(fixture);
    expect(payload.publishedAt).toBe("2024-05-10");
  });

  it("normalizes download refresh date even when download counts are absent", () => {
    const fixture = happyFixture();
    fixture.package.downloadsLastMonth = undefined;
    fixture.package.downloadsTotal = undefined;
    fixture.package.downloadsRefreshedAt = "2024-06-15T23:59:00Z";
    const payload = buildPackageSummarySuccessPayload(fixture);
    expect(payload.downloads).toEqual({ refreshedAt: "2024-06-15" });
  });

  it("omits severity/severityLabel when the score is null or non-positive", () => {
    const fixture = happyFixture();
    fixture.security = {
      vulnerabilityCount: 1,
      allVulnerabilityCount: 1,
      hasCurrentVulnerabilities: true,
      recentVulnerabilities: [
        {
          osvId: "GHSA-a",
          summary: "no score",
          severityScore: undefined,
          publishedAt: "2024-01-01T00:00:00Z",
        },
        {
          osvId: "GHSA-b",
          summary: "zero score",
          severityScore: 0,
          publishedAt: "2024-01-01T00:00:00Z",
        },
      ],
    };
    const payload = buildPackageSummarySuccessPayload(fixture);
    const recent = payload.vulnerabilities?.recent ?? [];
    expect(recent[0]?.severity).toBeUndefined();
    expect(recent[0]?.severityLabel).toBeUndefined();
    expect(recent[1]?.severity).toBeUndefined();
  });
});

describe("severityLabel — CVSS banding boundaries", () => {
  it("bands at the locked thresholds (<4 low, <7 medium, <9 high, ≥9 critical)", () => {
    expect(severityLabel(0.1)).toBe("low");
    expect(severityLabel(3.9)).toBe("low");
    expect(severityLabel(4.0)).toBe("medium");
    expect(severityLabel(6.9)).toBe("medium");
    expect(severityLabel(7.0)).toBe("high");
    expect(severityLabel(8.9)).toBe("high");
    expect(severityLabel(9.0)).toBe("critical");
    expect(severityLabel(10.0)).toBe("critical");
  });
});

describe("formatPackageSummaryTerminal", () => {
  it("strips terminal controls from unwrapped text while preserving the JSON values", () => {
    const fixture = happyFixture();
    fixture.package.homepage = `https://expressjs.com/${ESC}[31m`;
    fixture.package.repositoryUrl = `https://github.com/${ESC}[31mexpressjs/express`;
    const output = formatPackageSummaryTerminal(fixture, { now: FIXED_NOW });
    expect(output).not.toContain(ESC);
    expect(output).toContain("https://expressjs.com/");
    expect(output).toContain("https://github.com/expressjs/express");
    expect(buildPackageSummarySuccessPayload(fixture).homepage).toBe(
      fixture.package.homepage,
    );
  });

  it("renders the default triage block with repository popularity and vulnerability status", () => {
    const output = formatPackageSummaryTerminal(defaultPackageSummary, {
      useColors: false,
      now: FIXED_NOW,
    });
    expect(output).toContain("express @ 4.18.2 | MIT");
    expect(output).toContain("Fast, unopinionated");
    expect(output).toContain(
      "Repository       https://github.com/expressjs/express (63k stars, 14k forks, 123 issues)",
    );
    expect(vulnerabilityText(output)).toBe(
      "5 affect this version Advisories and fixes: githits pkg vulns 'npm:express@4.18.2' All versions: 5 known advisories for the package itself",
    );
    expect(output).not.toContain("Versions");
    expect(output).not.toContain("refreshed 2024-06-15");
    expect(output).not.toContain("GHSA-xxxx-xxxx-xxxx");
    expect(output).not.toContain("Install");
    expect(output).not.toContain("Usage");
  });

  it("verbose mode adds GitHub details, advisory history, and Recent changes", () => {
    const output = formatPackageSummaryTerminal(defaultPackageSummary, {
      verbose: true,
      useColors: false,
      now: FIXED_NOW,
    });
    expect(output).toContain("GitHub");
    expect(output).toContain("  Language     JavaScript");
    expect(output).toContain(
      "  Topics       framework, http, middleware, nodejs, web",
    );
    expect(output).toContain(
      "Recent advisories for the package itself (2 of 5, all versions)",
    );
    expect(output).toContain("GHSA-xxxx-xxxx-xxxx");
    expect(output).toContain("Recent changes");
    expect(output).toContain("Versions");
    expect(output).toContain("214 published");
    expect(output).toContain("refreshed 2024-06-15");
  });

  it("wraps vulnerability status at standard width with aligned continuation", () => {
    const output = formatPackageSummaryTerminal(defaultPackageSummary, {
      useColors: false,
      now: FIXED_NOW,
      terminalWidth: 80,
    });
    const lines = getVulnerabilityLines(output);
    const continuationPrefix = " ".repeat("Vulnerabilities".length + 2);
    expect(lines.length).toBe(3);
    expect(lines[1]?.startsWith(continuationPrefix)).toBe(true);
    expect(lines[2]?.slice(continuationPrefix.length)).toBe(
      "All versions: 5 known advisories for the package itself",
    );
    expect(lines.every((line) => displayWidth(line) <= 80)).toBe(true);
    expect(vulnerabilityText(output)).toBe(
      "5 affect this version Advisories and fixes: githits pkg vulns 'npm:express@4.18.2' All versions: 5 known advisories for the package itself",
    );
  });

  it("text output stays printable ASCII", () => {
    const output = formatPackageSummaryTerminal(defaultPackageSummary, {
      verbose: true,
      useColors: false,
      now: FIXED_NOW,
    });
    for (const char of output) {
      const code = char.charCodeAt(0);
      expect(
        code === 9 || code === 10 || code === 13 || (code >= 32 && code <= 126),
      ).toBe(true);
    }
  });

  it("no-color output contains no ANSI escape sequences", () => {
    const output = formatPackageSummaryTerminal(defaultPackageSummary, {
      useColors: false,
      now: FIXED_NOW,
      verbose: true,
    });
    expect(output).not.toContain("\x1b[");
  });

  it("uses non-bold cyan for URL substrings without coloring repository statistics", () => {
    const colored = formatPackageSummaryTerminal(defaultPackageSummary, {
      useColors: true,
      now: FIXED_NOW,
    });
    const plain = formatPackageSummaryTerminal(defaultPackageSummary, {
      useColors: false,
      now: FIXED_NOW,
    });

    expect(colored).toContain(
      `${colors.cyan}https://github.com/expressjs/express${colors.reset} (63k stars, 14k forks, 123 issues)`,
    );
    expect(colored).toContain(
      `${colors.cyan}https://expressjs.com${colors.reset}`,
    );
    expect(colored).not.toContain(`${colors.dim}https://`);
    expect(colored.replace(ANSI_SGR_PATTERN, "")).toBe(plain);
  });

  it("vulnerability status uses singular form for total = 1", () => {
    const fixture = happyFixture();
    fixture.security = {
      vulnerabilityCount: 1,
      allVulnerabilityCount: 1,
      hasCurrentVulnerabilities: true,
      recentVulnerabilities: [],
    };
    const output = formatPackageSummaryTerminal(fixture, {
      useColors: false,
      now: FIXED_NOW,
    });
    expect(vulnerabilityText(output)).toBe(
      "1 affects this version Advisories and fixes: githits pkg vulns 'npm:express@4.18.2' All versions: 1 known advisory for the package itself",
    );
  });

  it("renders explicit zero-vulnerability status", () => {
    const fixture = happyFixture();
    fixture.security = {
      vulnerabilityCount: 0,
      allVulnerabilityCount: 0,
      hasCurrentVulnerabilities: false,
      recentVulnerabilities: [],
    };
    const output = formatPackageSummaryTerminal(fixture, {
      useColors: false,
      now: FIXED_NOW,
    });
    expect(vulnerabilityText(output)).toBe(
      "None known to affect this version All versions: no known advisories for the package itself",
    );
  });

  it("renders history independently when latest vulnerability count is unavailable", () => {
    const fixture = happyFixture();
    fixture.security = {
      vulnerabilityCount: undefined,
      allVulnerabilityCount: 5,
      hasCurrentVulnerabilities: false,
      recentVulnerabilities: [],
    };
    const payload = buildPackageSummarySuccessPayload(fixture);
    expect(payload.vulnerabilities).toBeUndefined();
    expect(payload.advisoryHistory).toMatchObject({ total: 5 });

    const output = formatPackageSummaryTerminal(fixture, {
      useColors: false,
      now: FIXED_NOW,
    });
    expect(vulnerabilityText(output)).toBe(
      "Not available All versions: 5 known advisories for the package itself",
    );
  });

  it("uses the numeric latest count as authoritative when the auxiliary flag is false", () => {
    const fixture = happyFixture();
    fixture.security = {
      vulnerabilityCount: 2,
      allVulnerabilityCount: 2,
      hasCurrentVulnerabilities: false,
      recentVulnerabilities: [],
    };
    const payload = buildPackageSummarySuccessPayload(fixture);
    expect(payload.vulnerabilities?.affectsLatest).toBe(false);
    const output = formatPackageSummaryTerminal(fixture, {
      useColors: false,
      now: FIXED_NOW,
    });
    expect(vulnerabilityText(output)).toBe(
      "2 affect this version Advisories and fixes: githits pkg vulns 'npm:express@4.18.2' All versions: 2 known advisories for the package itself",
    );
  });

  it("keeps independent native history when combined findings exceed it", () => {
    const fixture = happyFixture();
    fixture.security = {
      vulnerabilityCount: 5,
      allVulnerabilityCount: 3,
      hasCurrentVulnerabilities: true,
      recentVulnerabilities: [],
    };
    const output = formatPackageSummaryTerminal(fixture, {
      useColors: false,
      now: FIXED_NOW,
      terminalWidth: 80,
    });
    const lines = getVulnerabilityLines(output);
    expect(vulnerabilityText(output)).toBe(
      "5 affect this version Advisories and fixes: githits pkg vulns 'npm:express@4.18.2' All versions: 3 known advisories for the package itself",
    );
    expect(lines.every((line) => displayWidth(line) <= 80)).toBe(true);
    expect(
      lines.slice(1).every((line) => line.startsWith(" ".repeat(17))),
    ).toBe(true);
    expect(output).not.toContain("Inspect history");
  });

  it("accepts repository findings when native history is zero", () => {
    const fixture = happyFixture();
    fixture.security = {
      vulnerabilityCount: 1,
      allVulnerabilityCount: 0,
      hasCurrentVulnerabilities: true,
      recentVulnerabilities: [],
    };
    const output = formatPackageSummaryTerminal(fixture, {
      useColors: false,
      now: FIXED_NOW,
    });
    expect(vulnerabilityText(output)).toBe(
      "1 affects this version Advisories and fixes: githits pkg vulns 'npm:express@4.18.2' All versions: no known advisories for the package itself",
    );
  });

  it("keeps vulnerability continuations within a narrow width", () => {
    const output = formatPackageSummaryTerminal(defaultPackageSummary, {
      useColors: false,
      now: FIXED_NOW,
      terminalWidth: 40,
    });
    const lines = getVulnerabilityLines(output);
    expect(lines.length).toBeGreaterThan(2);
    // The command stays whole, so it pastes as one line.
    expect(
      lines
        .filter((line) => !line.includes("Advisories and fixes: "))
        .every((line) => displayWidth(line) <= 40),
    ).toBe(true);
    expect(
      lines.slice(1).every((line) => line.startsWith(" ".repeat(17))),
    ).toBe(true);
    expect(vulnerabilityText(output)).toBe(
      "5 affect this version Advisories and fixes: githits pkg vulns 'npm:express@4.18.2' All versions: 5 known advisories for the package itself",
    );
  });

  it("keeps the vulnerability field evidence-only when history exceeds latest", () => {
    const fixture = happyFixture();
    fixture.security = {
      vulnerabilityCount: 0,
      allVulnerabilityCount: 5,
      hasCurrentVulnerabilities: false,
      recentVulnerabilities: [],
    };

    const output = formatPackageSummaryTerminal(fixture, {
      useColors: false,
      now: FIXED_NOW,
    });
    expect(vulnerabilityText(output)).toBe(
      "None known to affect this version All versions: 5 known advisories for the package itself",
    );
    expect(output).not.toContain("Inspect history");
  });

  it("does not append an action when latest evidence is unavailable", () => {
    const fixture = happyFixture();
    fixture.security = {
      vulnerabilityCount: undefined,
      allVulnerabilityCount: 5,
      hasCurrentVulnerabilities: false,
      recentVulnerabilities: [],
    };

    const output = formatPackageSummaryTerminal(fixture, {
      useColors: false,
      now: FIXED_NOW,
    });
    expect(output).not.toContain("Inspect history");

    fixture.security.allVulnerabilityCount = 0;
    const zeroHistory = formatPackageSummaryTerminal(fixture, {
      useColors: false,
      now: FIXED_NOW,
    });
    expect(zeroHistory).not.toContain("Inspect history");
  });

  it("does not render refresh metadata when no download count exists", () => {
    const fixture = happyFixture();
    fixture.package.downloadsLastMonth = undefined;
    fixture.package.downloadsTotal = undefined;
    fixture.package.downloadsRefreshedAt = "2024-06-15T23:59:00Z";
    const output = formatPackageSummaryTerminal(fixture, {
      verbose: true,
      useColors: false,
      now: FIXED_NOW,
    });
    expect(output).not.toContain("Downloads");
    expect(output).not.toContain("refreshed 2024-06-15");
  });

  it("omits license separator when license is null", () => {
    const fixture = happyFixture();
    fixture.package.license = undefined;
    const output = formatPackageSummaryTerminal(fixture, {
      useColors: false,
      now: FIXED_NOW,
    });
    expect(output.startsWith("express @ 4.18.2\n")).toBe(true);
  });

  it("renders without github block when fixture has no github repo", () => {
    const fixture = happyFixture();
    fixture.package.githubRepository = undefined;
    const output = formatPackageSummaryTerminal(fixture, {
      useColors: false,
      now: FIXED_NOW,
    });
    expect(output).not.toContain("GitHub");
    expect(output).not.toContain("stars");
  });

  it("renders GitHub popularity when repository URL is missing", () => {
    const fixture = happyFixture();
    fixture.package.repositoryUrl = undefined;
    const output = formatPackageSummaryTerminal(fixture, {
      useColors: false,
      now: FIXED_NOW,
    });
    expect(output).toContain(
      "GitHub           63k stars, 14k forks, 123 issues",
    );
  });

  describe("repository availability", () => {
    const observedAt = "2026-10-07T10:50:23Z";
    const availabilityCheckedAt = "2026-12-26T02:03:57Z";
    const render = (
      github: Record<string, string>,
      options: { terminalWidth?: number; verbose?: boolean } = {},
      repositoryUrl: string | undefined = "https://github.com/acme/tool",
    ): string => {
      const fixture = happyFixture();
      fixture.package.repositoryUrl = repositoryUrl || undefined;
      Object.assign(fixture.package.githubRepository ?? {}, github);
      return formatPackageSummaryTerminal(fixture, {
        useColors: false,
        now: FIXED_NOW,
        ...options,
      });
    };

    it.each([false, true])(
      "explains a missing repository below its facts (verbose=%s)",
      (verbose) => {
        expect(
          render(
            { observedAt, availability: "NOT_FOUND", availabilityCheckedAt },
            { verbose },
          ),
        ).toContain(
          [
            "Repository       https://github.com/acme/tool (63k stars, 14k forks, 123 issues)",
            "                 Not found on GitHub as of 2026-12-26 (made private or removed).",
            "                 Repository facts last read 2026-10-07.",
            "Homepage",
          ].join("\n"),
        );
      },
    );

    it("explains a replaced repository below its facts", () => {
      expect(
        render({ observedAt, availability: "REPLACED", availabilityCheckedAt }),
      ).toContain(
        [
          "                 Another project uses this address as of 2026-12-26. Repository",
          "                 facts describe the original project, last read 2026-10-07.",
          "Homepage",
        ].join("\n"),
      );
    });

    it("keeps the status when the repository URL is missing", () => {
      expect(
        render(
          { observedAt, availability: "NOT_FOUND", availabilityCheckedAt },
          {},
          "",
        ),
      ).toMatch(/GitHub .*issues\n {17}Not found on GitHub as of 2026-12-26/);
    });

    it.each([
      [
        "NOT_FOUND",
        [
          "GitHub           Not found on GitHub as of 2026-12-26 (made private or removed).",
          "                 Repository facts last read 2026-10-07.",
        ],
      ],
      [
        "REPLACED",
        [
          "GitHub           Another project uses this address as of 2026-12-26. Repository",
          "                 facts describe the original project, last read 2026-10-07.",
        ],
      ],
    ])(
      "keeps %s when the URL and popularity are missing",
      (availability, lines) => {
        const fixture = happyFixture();
        fixture.package.repositoryUrl = undefined;
        fixture.package.githubRepository = {
          observedAt,
          availability,
          availabilityCheckedAt,
        };
        expect(
          formatPackageSummaryTerminal(fixture, {
            useColors: false,
            now: FIXED_NOW,
          }),
        ).toContain([...lines, "Homepage"].join("\n"));
      },
    );

    it("wraps the status to a narrow terminal", () => {
      const lines = render(
        { observedAt, availability: "NOT_FOUND", availabilityCheckedAt },
        { terminalWidth: 45 },
      ).split("\n");
      const start = lines.findIndex((line) => line.startsWith("Repository"));
      const end = lines.findIndex((line) => line.startsWith("Homepage"));
      const note = lines.slice(start + 1, end);
      expect(note.length).toBeGreaterThan(2);
      for (const line of note) expect(line.length).toBeLessThanOrEqual(45);
    });

    it.each([
      ["NOT_FOUND", "Not found on GitHub (made private or removed).\n"],
      [
        "REPLACED",
        "Another project uses this address. Repository facts describe\n                 the original project.\n",
      ],
    ])("omits absent dates for %s", (availability, expected) => {
      expect(render({ availability })).toContain(expected);
    });

    it.each([
      [
        "NOT_FOUND",
        { availabilityCheckedAt },
        "Not found on GitHub as of 2026-12-26 (made private or removed). Homepage",
      ],
      [
        "NOT_FOUND",
        { observedAt },
        "Not found on GitHub (made private or removed). Repository facts last read 2026-10-07. Homepage",
      ],
      [
        "REPLACED",
        { availabilityCheckedAt },
        "Another project uses this address as of 2026-12-26. Repository facts describe the original project. Homepage",
      ],
      [
        "REPLACED",
        { observedAt },
        "Another project uses this address. Repository facts describe the original project, last read 2026-10-07. Homepage",
      ],
    ])(
      "omits only the absent date for %s with %j",
      (availability, dates, expected) => {
        expect(
          render({ availability, ...dates }).replace(/\s+/g, " "),
        ).toContain(expected);
      },
    );

    it.each([undefined, "AVAILABLE", "A_FUTURE_STATUS"])(
      "adds nothing for %s",
      (availability) => {
        expect(
          render({
            observedAt,
            ...(availability ? { availability, availabilityCheckedAt } : {}),
          }),
        ).toBe(render({}));
      },
    );
  });

  it("marks archived repositories in default popularity text", () => {
    const fixture = happyFixture();
    if (fixture.package.githubRepository) {
      fixture.package.githubRepository.archived = true;
    }
    const output = formatPackageSummaryTerminal(fixture, {
      useColors: false,
      now: FIXED_NOW,
    });
    expect(output).toContain(
      "Repository       https://github.com/expressjs/express ([ARCHIVED], 63k stars, 14k forks, 123 issues)",
    );
  });

  it("wraps description at 80 cols and uses 80-col fallback when stdout.columns is undefined", () => {
    const fixture = happyFixture();
    fixture.package.description = "lorem ipsum ".repeat(20).trim();
    const output = formatPackageSummaryTerminal(fixture, {
      useColors: false,
      now: FIXED_NOW,
      terminalWidth: undefined,
    });
    const descriptionLines = output
      .split("\n")
      .filter((line) => line.startsWith("lorem"));
    for (const line of descriptionLines) {
      expect(line.length).toBeLessThanOrEqual(80);
    }
  });

  it("renders topics in verbose GitHub block", () => {
    const output = formatPackageSummaryTerminal(defaultPackageSummary, {
      verbose: true,
      useColors: false,
      now: FIXED_NOW,
    });
    expect(output).toContain(
      "  Topics       framework, http, middleware, nodejs, web",
    );
    expect(output.match(/Topics/g)?.length).toBe(1);
  });
});

describe("selected release and registry pointer", () => {
  it("distinguishes unresolved links from release assertions on both surfaces", () => {
    const fixture = happyFixture();
    fixture.requestedVersion = fixture.package.version;
    const url = "https://example.org/actual-publisher-license";
    fixture.package.licenseInfo = {
      displayValue: "See license URL",
      identifiedExpression: null,
      publisherEvidence: {
        observations: [
          {
            observation: {
              scope: "RELEASE",
              field: "licenseUrl",
              statements: [url],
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
          message: "The publisher reference has not been inspected.",
        },
      ],
    };
    const json = buildPackageSummarySuccessPayload(fixture);
    expect(json.license).toBeUndefined();
    expect(json.licenseInfo?.identifiedExpression).toBeNull();
    expect(formatPackageSummaryTerminal(fixture)).not.toContain(url);
    for (const surface of ["cli", "mcp"] as const) {
      const text = formatPackageSummaryTerminal(fixture, {
        surface,
        verbose: true,
        terminalWidth: 45,
      });
      expect(text).toContain("Identified expression: unresolved");
      expect(text).toContain(url);
      expect(text).toContain("version_not_resolved");
      expect(text.replace(/\s+/g, " ")).toContain(
        "The publisher reference has not been inspected.",
      );
    }
  });

  it("keeps long publisher text in JSON and exposes blocking paths and complete links in text", () => {
    const fixture = happyFixture();
    const statement = "BSD License ".repeat(120) + "End of terms";
    const url = "https://example.org/" + "a".repeat(220);
    fixture.package.licenseInfo = {
      identifiedExpression: null,
      publisherEvidence: {
        observations: [
          {
            observation: {
              field: "license",
              scope: "RELEASE",
              statements: [statement, url],
            },
          },
        ],
      },
      repositoryEvidence: {
        repositoryUrl: "https://github.com/pandas-dev/pandas",
        commitSha: "f".repeat(40),
        status: "unclassified",
        files: [],
        fileSelection: { blockers: [{ path: "LICENSES" }] },
      },
    };
    expect(
      buildPackageSummarySuccessPayload(fixture).licenseInfo?.publisherEvidence
        ?.observations[0]?.observation.statements,
    ).toEqual([statement, url]);
    for (const surface of ["cli", "mcp"] as const) {
      const text = formatPackageSummaryTerminal(fixture, {
        surface,
        verbose: true,
        terminalWidth: 60,
      });
      expect(text).toContain("BSD License");
      expect(text).not.toContain("End of terms");
      expect(text).toContain(surface === "cli" ? "--json" : 'format="json"');
      expect(text).toContain(url);
      expect(text).toContain('Blocking path: "LICENSES"');
    }
  });

  it("keeps the original archive member and repository read target distinct", () => {
    const fixture = happyFixture();
    const commitSha = "ea549b790ae9903f9bf455d0ae4ac31257e89ba1";
    const target = `github:senchalabs/connect@${commitSha}`;
    fixture.package.licenseInfo = {
      identifiedExpression: "MIT",
      kind: "REPOSITORY_DETECTION",
      repositoryEvidence: {
        repositoryUrl: "https://github.com/senchalabs/connect",
        commitSha,
        status: "classified",
        fileSelection: null,
        files: [
          { readTarget: { target, path: "LICENSE" } },
          { readTarget: { target, path: "licenses/\tNOTICE" } },
        ],
      },
    };
    const text = formatPackageSummaryTerminal(fixture, { verbose: true });
    expect(text).toContain("Identified expression: MIT");
    expect(text).toContain(`githits read '${target}' 'LICENSE'`);

    expect(
      formatPackageSummaryTerminal(fixture, { verbose: true, surface: "mcp" }),
    ).toContain(`read target="${target}" path="LICENSE"`);
    fixture.package.licenseInfo = {
      identifiedExpression: "zlib-acknowledgement",
      kind: "PUBLISHED_ARTIFACT",
      publishedArtifacts: [
        {
          archiveUrl: "https://example.org/nunit.nupkg",
          files: [
            {
              originalAvailable: true,
              retrieval: {
                path: "./License  Terms.txt",
                archiveSha256: "b".repeat(64),
                readerRevision: 1,
              },
            },
          ],
        },
      ],
    };
    const archive = formatPackageSummaryTerminal(fixture, { verbose: true });
    expect(archive).toContain("Identified expression: zlib-acknowledgement");
    expect(archive).toContain('"./License  Terms.txt"');
    expect(archive).toContain("b".repeat(64));
    expect(archive).not.toContain(target);
    expect(text).toContain(`githits read '${target}' $'licenses/\\x09NOTICE'`);
  });

  it("preserves the unpinned license label and scopes pinned license context", () => {
    const fixture = happyFixture();
    fixture.package.license = "Apache-2.0";
    fixture.package.licenseInfo = {
      displayValue: "Apache-2.0",
      kind: "CONTEXT",
      scope: "REPOSITORY",
      status: "classified",
    };
    expect(formatPackageSummaryTerminal(fixture).split("\n")[0]).toContain(
      " | Apache-2.0",
    );
    expect(buildPackageSummarySuccessPayload(fixture).license).toBe(
      "Apache-2.0",
    );
    fixture.requestedVersion = fixture.package.version;
    const pinned = formatPackageSummaryTerminal(fixture);
    expect(pinned.split("\n")[0]).not.toContain("Apache-2.0");
    expect(pinned).toMatch(/License context\s+Apache-2.0/);
    expect(buildPackageSummarySuccessPayload(fixture)).toMatchObject({
      licenseInfo: { displayValue: "Apache-2.0", scope: "REPOSITORY" },
    });
    expect(buildPackageSummarySuccessPayload(fixture)).not.toHaveProperty(
      "license",
    );
  });

  it.each([
    [
      "NPM",
      "path-is-absolute",
      "1.0.1",
      "2.0.0",
      "DEPRECATED",
      "latest 2.0.0 is deprecated; showing 1.0.1 (what npm installs)",
    ],
    [
      "PYPI",
      "example",
      "1.9.3",
      "2.0.0",
      "YANKED",
      "latest 2.0.0 is yanked; showing 1.9.3",
    ],
    [
      "NPM",
      "example",
      "1.0.0",
      "2.0.0",
      "NO_FILES",
      "latest 2.0.0 has no files; showing 1.0.0",
    ],
    [
      "NUGET",
      "example",
      "1.0.0",
      "2.0.0",
      "UNLISTED",
      "latest 2.0.0 is unlisted; showing 1.0.0",
    ],
    [
      "NUGET",
      "preview",
      undefined,
      "1.27.0-preview.1",
      "PRERELEASE_EXCLUDED",
      "latest 1.27.0-preview.1 is a prerelease; no default release; installing it requires an explicit version",
    ],
    [
      "NUGET",
      "preview",
      "1.27.0-preview.1",
      "1.27.0-preview.1",
      "PRERELEASE_EXCLUDED",
      "latest 1.27.0-preview.1 is a prerelease; no default release; installing it requires an explicit version",
    ],
  ] as const)(
    "explains %s:%s selected %s vs %s",
    (registry, name, version, latestVersion, reason, explanation) => {
      const fixture = happyFixture();
      Object.assign(fixture.package, {
        registry,
        name,
        version,
        latestVersion,
        publishedAt: version ? "2024-01-02T00:00:00Z" : undefined,
        latestVersionPublishedAt: "2025-03-04T00:00:00Z",
        registryLatestDifference: { version: latestVersion, reason },
      });
      const payload = buildPackageSummarySuccessPayload(fixture);
      expect(payload.version).toBe(version);
      expect(payload.latestVersion).toBe(latestVersion);
      expect(payload.latestVersionPublishedAt).toBe("2025-03-04");
      expect(payload.vulnerabilities?.affectsSelectedVersion).toBe(true);
      expect(payload.vulnerabilities).not.toHaveProperty("affectsLatest");
      expect(payload.vulnerabilities?.recent).toEqual(
        payload.advisoryHistory?.recent,
      );
      expect(payload.registryLatestDifference).toEqual({
        version: latestVersion,
        reason,
      });
      expect(payload.publishedAt).toBe(version ? "2024-01-02" : undefined);
      for (const verbose of [false, true]) {
        const text = formatPackageSummaryTerminal(fixture, {
          verbose,
          now: FIXED_NOW,
        });
        expect(text.split("\n")[0]).toContain(
          version ? `@ ${version}` : "no selected version",
        );
        expect(text.split("\n\n")[1]!.replace(/\s+/g, " ")).toBe(explanation);
        expect(text).toContain("this version");
        expect(text).not.toMatch(/Selected:|Latest:/);
        expect(text).not.toContain("undefined");
        if (registry !== "NPM")
          expect(text).not.toContain("(what npm installs)");
        const narrow = formatPackageSummaryTerminal(fixture, {
          verbose,
          now: FIXED_NOW,
          terminalWidth: 40,
        });
        const explanationLines = narrow.trimEnd().split("\n\n")[1]!.split("\n");
        expect(explanationLines.every((line) => displayWidth(line) <= 40)).toBe(
          true,
        );
      }
    },
  );

  it("explains a non-prerelease difference with no selected release", () => {
    const fixture = happyFixture();
    fixture.package.version = undefined;
    fixture.package.publishedAt = undefined;
    fixture.package.registryLatestDifference = {
      version: "2.0.0",
      reason: "YANKED",
    };
    const output = formatPackageSummaryTerminal(fixture);
    expect(output).toContain("latest 2.0.0 is yanked; no default release");
    expect(output).not.toContain("showing");
  });

  it("does not call an excluded pointer the npm default when the API returns it as version", () => {
    const fixture = happyFixture();
    fixture.package.version = "2.0.0";
    fixture.package.registryLatestDifference = {
      version: "2.0.0",
      reason: "DEPRECATED",
    };
    const output = formatPackageSummaryTerminal(fixture);
    expect(output).toContain("latest 2.0.0 is deprecated; no default release");
    expect(output).not.toContain("showing");
    expect(output).not.toContain("what npm installs");
  });

  it("keeps a negative assessment on a release marked non-latest", () => {
    const fixture = happyFixture();
    fixture.package.isLatest = false;
    fixture.security = {
      vulnerabilityCount: 0,
      hasCurrentVulnerabilities: false,
    };
    const payload = buildPackageSummarySuccessPayload(fixture);
    expect(payload.vulnerabilities).toEqual({
      total: 0,
      affectsSelectedVersion: false,
    });
  });

  it("keeps ordinary human output free of pointer explanations", () => {
    const fixture = happyFixture();
    expect(
      buildPackageSummarySuccessPayload(fixture).registryLatestDifference,
    ).toBeUndefined();
    const output = formatPackageSummaryTerminal(fixture, { now: FIXED_NOW });
    expect(output).toStartWith("express @ 4.18.2 | MIT\n");
    expect(output).toContain("5 affect this version");
    expect(output).not.toContain("showing");
    expect(output).not.toContain("default release");
  });
});

for (const verbose of [false, true]) {
  it.each([
    [1501, 1501, 2],
    [1501, 8501, 9],
    [8501, 1501, 9],
  ])(
    `combines metadata notices once using the larger delay in verbose=${verbose}: github=%s provenance=%s`,
    (githubMs, provenanceMs, expectedSeconds) => {
      const summary = happyFixture();
      const facts = {
        code: "RATE_LIMITED" as const,
        retryable: true,
        rateLimitScope: "repository_provider" as const,
        tokenSource: "app" as const,
      };
      summary.package.githubRepositoryError = {
        ...facts,
        message: "GitHub metadata temporarily unavailable (RATE_LIMITED).",
        retryAfterMs: githubMs,
        retryAfterSeconds: githubMs / 1000,
      };
      summary.package.registryRepositoryError = {
        ...facts,
        message:
          "Registry provenance and lifecycle warnings temporarily unavailable (RATE_LIMITED).",
        retryAfterMs: provenanceMs,
        retryAfterSeconds: provenanceMs / 1000,
      };
      const output = formatPackageSummaryTerminal(summary, {
        verbose,
        terminalWidth: 80,
        now: FIXED_NOW,
      });
      expect(output.replace(/\s+/g, " ")).toContain(
        "GitHub metadata, registry provenance and lifecycle warnings temporarily unavailable",
      );
      expect(output).not.toContain(
        "Repository provider is temporarily rate limited.",
      );
      expect(output.match(/Try again in \d+ seconds\./g)).toEqual([
        `Try again in ${expectedSeconds} seconds.`,
      ]);
      const json = buildPackageSummarySuccessPayload(summary);
      expect(json.githubError).toEqual(summary.package.githubRepositoryError);
      expect(json.provenanceError).toEqual(
        summary.package.registryRepositoryError,
      );
    },
  );
}

describe("combined overview uncertainty", () => {
  it.each([
    "UNKNOWN",
    "UNSUPPORTED",
    "NOT_ASSESSED",
    "FUTURE\u001b[31m_STATUS",
  ])("does not turn %s into a negative assessment", (assessmentStatus) => {
    const fixture = happyFixture();
    fixture.security = {
      vulnerabilityCount: 0,
      hasCurrentVulnerabilities: false,
      assessmentStatus,
      assessmentComplete: false,
      unknownVulnerabilityCount: assessmentStatus === "UNKNOWN" ? 1 : 0,
    };
    const payload = buildPackageSummarySuccessPayload(fixture);
    expect(payload.vulnerabilities?.assessmentStatus).toBe(assessmentStatus);
    expect(payload.advisoryHistory).toBeUndefined();
    const text = formatPackageSummaryTerminal(fixture);
    expect(text).not.toContain("none affected");
    expect(text).not.toContain("\u001b");
    expect(text).toContain("All versions: not available");
  });
  it.each([0, 1])(
    "preserves %s confirmed positives with incomplete coverage",
    (count) => {
      const fixture = happyFixture();
      fixture.security = {
        vulnerabilityCount: count,
        hasCurrentVulnerabilities: count > 0,
        allVulnerabilityCount: 0,
        assessmentStatus: count ? "AFFECTED" : "NON_AFFECTING",
        assessmentComplete: false,
        assessmentReasons: ["RELATED_APPLICABILITY_UNPROVED"],
        unknownVulnerabilityCount: 0,
      };
      const text = formatPackageSummaryTerminal(fixture);
      expect(text).toContain(
        count
          ? "1 affects this version"
          : "None confirmed to affect this version",
      );
      expect(text.replace(/\s+/g, " ")).toContain(
        "Related findings are not established as affecting this package",
      );
      expect(text).not.toMatch(/none affected|inconsistent/);
    },
  );
  it.each([
    [
      2,
      "CONTINUING",
      undefined,
      "2 affect this version; GitHits is still checking",
    ],
    [
      0,
      "CONTINUING",
      undefined,
      "None confirmed to affect this version; GitHits is still checking",
    ],
    [2, "STOPPED", undefined, "2 affect this version Advisories and fixes:"],
    // One advisory's own check does not leave the whole count open.
    [
      2,
      "CONTINUING",
      "CVE-2026-1",
      "2 affect this version Advisories and fixes:",
    ],
  ])(
    "marks a count that a running check can raise: %s, %s, %s",
    (count, progress, advisoryId, expected) => {
      const fixture = happyFixture();
      fixture.security = {
        vulnerabilityCount: count,
        hasCurrentVulnerabilities: count > 0,
        allVulnerabilityCount: 0,
        assessmentStatus: count ? "AFFECTED" : "NON_AFFECTING",
        assessmentComplete: false,
        assessmentReasons: ["SHIPPED_COMPONENTS_INCOMPLETE"],
        unknownVulnerabilityCount: 0,
        coverageGaps: [
          {
            check: "shipped_components",
            reason: "preparation_pending",
            message: "Fixture check is running.",
            nextStep: "Fixture step.",
            progress,
            ...(advisoryId && { advisoryId }),
          },
        ],
      };
      for (const surface of ["cli", "mcp"] as const)
        expect(
          formatPackageSummaryTerminal(fixture, { surface }).replace(
            /\s+/g,
            " ",
          ),
        ).toContain(expected);
    },
  );
  it("does not default missing affectedness to false", () => {
    const fixture = happyFixture();
    fixture.security = { vulnerabilityCount: 1 };
    expect(buildPackageSummarySuccessPayload(fixture).vulnerabilities).toEqual({
      total: 1,
    });
  });
  it("keeps native history when selected security is unavailable and renders it once", () => {
    const fixture = happyFixture();
    delete fixture.security!.vulnerabilityCount;
    const payload = buildPackageSummarySuccessPayload(fixture);
    expect(payload.vulnerabilities).toBeUndefined();
    expect(payload.advisoryHistory?.recent).toHaveLength(2);
    const text = formatPackageSummaryTerminal(fixture, { verbose: true });
    expect(text).toContain("Not available");
    expect(text.split("GHSA-xxxx-xxxx-xxxx")).toHaveLength(2);
  });
});

describe("published native recent history alias", () => {
  it("preserves published native recent history alias", () => {
    const payload = buildPackageSummarySuccessPayload(happyFixture());
    const expectedRecent: LeanVulnerability[] = [
      {
        id: "GHSA-xxxx-xxxx-xxxx",
        summary: "Open redirect vulnerability in default error handler",
        severity: 7.5,
        severityLabel: "high",
        publishedAt: "2024-06-01",
      },
      {
        id: "GHSA-yyyy-yyyy-yyyy",
        summary: "Prototype pollution via query parser",
        severity: 5.3,
        severityLabel: "medium",
        publishedAt: "2024-03-12",
      },
    ];

    expect(payload.vulnerabilities?.recent).toEqual(expectedRecent);
    expect(payload.advisoryHistory?.recent).toEqual(expectedRecent);
  });
});

describe("effective overview assessment facts", () => {
  it.each([
    [
      "SOURCE_NOT_ASSESSED",
      "Some advisory assessments are not available for this release",
    ],
    ["LOOKUP_FAILED", "Advisory lookup failed"],
    ["INVALID_VERSION", "Version could not be evaluated"],
    ["SOURCE_PREPARING", "Some advisory assessments are still running"],
    ["SOURCE_INCOMPLETE", "Some advisory results could not be determined"],
    ["SOURCE_UNAVAILABLE", "Some advisory data is unavailable"],
    [
      "RELATED_APPLICABILITY_UNPROVED",
      "Related findings are not established as affecting this package",
    ],
    [
      "FUTURE_REASON\u001b[31m",
      "Some advisory results could not be determined",
    ],
  ])(
    "preserves genuine %s uncertainty without a manual-analysis command",
    (reason, explanation) => {
      const fixture = happyFixture();
      fixture.security = {
        vulnerabilityCount: 0,
        hasCurrentVulnerabilities: false,
        allVulnerabilityCount: 6,
        assessmentStatus: "NON_AFFECTING",
        assessmentComplete: false,
        assessmentReasons: [reason],
        unknownVulnerabilityCount: 0,
      };
      const before = buildPackageSummarySuccessPayload(fixture);
      const text = formatPackageSummaryTerminal(fixture, { terminalWidth: 38 });
      expect(text.replace(/\s+/g, " ")).toContain(explanation);
      expect(text.replace(/\s+/g, " ")).toContain(
        "None confirmed to affect this version",
      );
      expect(text).not.toMatch(
        /Coverage:|coverage incomplete|checks not assessed|none affected|pkg_vulns|githits pkg vulns|Review|report below/,
      );
      expect(text).not.toContain("\u001b");
      expect(buildPackageSummarySuccessPayload(fixture)).toEqual(before);
      expect(before.vulnerabilities?.assessmentReasons).toEqual([reason]);
      expect(before.vulnerabilities?.assessmentComplete).toBe(false);
    },
  );
  it("keeps confirmed findings and actual package unknowns beside genuine Related uncertainty", () => {
    const fixture = happyFixture();
    fixture.security = {
      vulnerabilityCount: 1,
      hasCurrentVulnerabilities: true,
      assessmentStatus: "AFFECTED",
      assessmentComplete: false,
      unknownVulnerabilityCount: 2,
      assessmentReasons: ["RELATED_APPLICABILITY_UNPROVED"],
    };
    const text = formatPackageSummaryTerminal(fixture).replace(/\s+/g, " ");
    expect(text).toContain("1 affects this version");
    expect(text).toContain(
      "2 advisories could not be evaluated for this version.",
    );
    expect(text).toContain(
      "Related findings are not established as affecting this package",
    );
    expect(text).toContain(
      "githits pkg vulns 'npm:express@4.18.2' --scope unknown",
    );
  });
  it("keeps Zig advisory counts without suggesting a report Zig cannot run", () => {
    const fixture = happyFixture();
    fixture.package.registry = "ZIG";
    fixture.package.name = "gh/fixture/demo";
    fixture.security = {
      vulnerabilityCount: 0,
      hasCurrentVulnerabilities: false,
      assessmentStatus: "UNSUPPORTED",
      assessmentComplete: false,
      unknownVulnerabilityCount: 1,
    };
    const text = formatPackageSummaryTerminal(fixture).replace(/\s+/g, " ");
    expect(text).toContain(
      "1 advisory could not be evaluated for this version.",
    );
    expect(text).not.toContain("Inspect undecided advisories:");
  });
  it("renders a resolved zero as the result without caveats or manual remedies", () => {
    const fixture = happyFixture();
    Object.assign(fixture.security!, {
      vulnerabilityCount: 0,
      hasCurrentVulnerabilities: false,
      assessmentStatus: "NON_AFFECTING",
      assessmentComplete: true,
      assessmentReasons: [],
      unknownVulnerabilityCount: 0,
    });
    for (const verbose of [false, true]) {
      const text = formatPackageSummaryTerminal(fixture, { verbose });
      expect(text).toContain("None known to affect this version");
      expect(text).not.toMatch(
        /Coverage|report below|pkg vulns|pkg_vulns|running|Start|Review|could not/,
      );
    }
  });
});

it.each([
  { assessmentReasons: [] },
  { assessmentReasons: ["UNSUPPORTED_NATIVE_CORPUS"] },
  {
    assessmentReasons: [
      "UNSUPPORTED_NATIVE_CORPUS",
      "RELATED_APPLICABILITY_UNPROVED",
    ],
  },
  { assessmentReasons: ["UNSUPPORTED_NATIVE_CORPUS", "FUTURE_REASON"] },
])(
  "does not repeat the unsupported overview fact while retaining distinct reasons %j",
  ({
    assessmentReasons: inputReasons,
  }: {
    assessmentReasons: readonly string[];
  }) => {
    const assessmentReasons = [...inputReasons];
    const fixture = happyFixture();
    fixture.security = {
      vulnerabilityCount: 0,
      hasCurrentVulnerabilities: false,
      assessmentStatus: "UNSUPPORTED",
      assessmentComplete: false,
      assessmentReasons,
    };
    const before = buildPackageSummarySuccessPayload(fixture);
    const text = formatPackageSummaryTerminal(fixture).replace(/\s+/g, " ");
    expect(text.match(/not supported for this registry/g)).toHaveLength(1);
    expect(text).not.toContain("Some advisory results could not be determined");
    expect(text.includes("Related findings are not established")).toBe(
      assessmentReasons.includes("RELATED_APPLICABILITY_UNPROVED"),
    );
    expect(text).not.toContain("FUTURE_REASON");
    expect(buildPackageSummarySuccessPayload(fixture)).toEqual(before);
  },
);

it("reports a scheduled coverage check even without unresolved advisory rows", () => {
  const fixture = happyFixture();
  const gap = {
    check: "repository_ancestry",
    reason: "provider_retry_scheduled",
    message: "The repository check has a scheduled retry.",
    nextStep:
      "GitHits will retry automatically at or after the indicated time.",
    retryAt: "2026-12-08T15:00:00Z",
  };
  fixture.security = {
    vulnerabilityCount: 0,
    assessmentComplete: false,
    assessmentReasons: ["SOURCE_INCOMPLETE"],
    coverageGaps: [gap],
    unknownVulnerabilityCount: 0,
  };
  const text = formatPackageSummaryTerminal(fixture).replace(/\s+/g, " ");
  expect(text).toContain(`Incomplete checks for this release ${gap.message}`);
  expect(text).toContain("(retry after 2026-12-08 15:00 UTC)");
  expect(
    formatPackageSummaryTerminal(fixture, { verbose: true }).replace(
      /\s+/g,
      " ",
    ),
  ).toContain(`Scheduled retry: ${gap.retryAt}.`);
  expect(text).not.toContain("Some advisory results could not be determined");
  expect(text).not.toContain("--scope unknown");
  expect(
    buildPackageSummarySuccessPayload(fixture).vulnerabilities?.coverageGaps,
  ).toEqual([gap]);
});

it("retains positives and groups repeated release limitations in overviews", () => {
  const fixture = happyFixture();
  const corpusChecks = [
    {
      corpus: "GITHUB_PROJECT_PACKAGES",
      state: "PARTIAL",
      acquisitionStatus: "FAILED",
      lastSuccessAt: "2026-12-12T10:00:00Z",
      lastFullSuccessAt: null,
    },
  ];
  const gap = {
    advisoryId: "CVE-A",
    check: "package_applicability",
    reason: "related_component_unproved",
    message:
      "The evidence does not establish that the affected component is included in this package release.",
    nextStep: "Check files",
  };
  fixture.security = {
    vulnerabilityCount: 2,
    assessmentComplete: false,
    assessmentStatus: "AFFECTED",
    corpusChecks,
    coverageGaps: [gap, { ...gap, advisoryId: "CVE-B" }],
  };
  expect(
    buildPackageSummarySuccessPayload(fixture).vulnerabilities?.corpusChecks,
  ).toEqual({
    GITHUB_PROJECT_PACKAGES: { state: "PARTIAL", refresh: "FAILED" },
  });
  expect(
    buildPackageSummarySuccessPayload(fixture, { verbose: true })
      .vulnerabilities?.corpusChecks,
  ).toEqual(corpusChecks);
  const text = formatPackageSummaryTerminal(fixture);
  expect(text).toContain("2 affect this version");
  expect(text).toContain(
    "Advisory sources: only partly read: GitHub project advisories",
  );
  expect(formatPackageSummaryTerminal(fixture, { verbose: true })).toContain(
    "GitHub project advisories: only partly read (last update failed); last updated",
  );
  // Both advisories share the backend's reason, stated once.
  expect(
    text.replace(/\s+/g, " ").match(/affected component is included/g),
  ).toHaveLength(1);
  // CLI readers get the advisory lookup; MCP has no such tool.
  for (const verbose of [false, true]) {
    expect(
      formatPackageSummaryTerminal(fixture, { verbose, surface: "cli" }),
    ).toContain("\nIDs: CVE-A, CVE-B\n");
    expect(
      formatPackageSummaryTerminal(fixture, { verbose, surface: "mcp" }),
    ).not.toContain("Details:");
  }
});

it.each([1, 3, 4, 10])(
  "names all %i unresolved advisories of a group once in overviews",
  (count) => {
    const ids = Array.from(
      { length: count },
      (_, index) => `CVE-${String(index + 1).padStart(2, "0")}`,
    );
    const fixture = happyFixture();
    fixture.security = {
      vulnerabilityCount: 0,
      assessmentComplete: false,
      assessmentStatus: "UNKNOWN",
      coverageGaps: ids.map((advisoryId) => ({
        advisoryId,
        check: "shipped_components",
        reason: "diverged_git_fix_boundary",
        message: "GitHits needs release evidence.",
        nextStep: "Check the publisher's affected releases.",
      })),
    };
    // Identical messages that do not name an advisory group.
    const guidance =
      "GitHits needs release evidence. Check the publisher's affected releases.";
    const render = (surface: "cli" | "mcp", verbose = false) =>
      formatPackageSummaryTerminal(fixture, {
        surface,
        verbose,
        terminalWidth: 240,
      }).split("\n");
    const cli = render("cli");
    const row = cli.findIndex((line) => line.trim() === guidance);
    expect(row).toBeGreaterThan(0);
    // One advisory is a lookup; several are one list.
    const named =
      count === 1
        ? `Details: githits vulns ${ids[0]}`
        : `IDs: ${ids.join(", ")}`;
    expect(cli.slice(row + 1).join(" ")).toStartWith(named);
    expect(cli.join("\n").match(/CVE-\d/g)).toHaveLength(count);
    expect(cli.join("\n")).not.toContain("not shown");
    const mcp = render("mcp").join("\n");
    expect(mcp.replace(/\s+/g, " ")).toContain(
      count === 1 ? `${ids[0]}: ${guidance}` : `${guidance} ${named}`,
    );
    expect(mcp).not.toContain("Details:");
    expect(mcp).not.toContain("not shown");
    expect(render("cli", true).join(" ")).toContain(named);
    // Each verbose line names its advisory beside the cause.
    for (const surface of ["cli", "mcp"] as const) {
      const verbose = render(surface, true).join(" ");
      for (const id of ids) expect(verbose).toContain(`${id} — ${guidance}`);
    }
  },
);

it("wraps a long overview ID list", () => {
  const fixture = happyFixture();
  fixture.security = {
    vulnerabilityCount: 0,
    assessmentComplete: false,
    assessmentStatus: "UNKNOWN",
    coverageGaps: [
      "-GHSA-dash",
      ...Array.from({ length: 9 }, (_, index) => `CVE-2026-10000${index + 1}`),
    ].map((advisoryId) => ({
      advisoryId,
      check: "shipped_components",
      reason: "invalid_range",
      message: `${advisoryId} — The range is invalid.`,
      nextStep: "Check the publisher's ranges.",
    })),
  };
  const lines = formatPackageSummaryTerminal(fixture, {
    surface: "cli",
    terminalWidth: 80,
  }).split("\n");
  const row = lines.indexOf("10 undecided advisories");
  expect(lines[row + 1]).toBe(
    "The range is invalid. Check the publisher's ranges.",
  );
  expect(lines.slice(row).every((line) => line.length <= 80)).toBe(true);
  expect(lines.slice(row + 2).join(" ")).toContain(
    `IDs: -GHSA-dash, ${Array.from(
      { length: 9 },
      (_, index) => `CVE-2026-10000${index + 1}`,
    ).join(", ")}`,
  );
  expect(lines.join("\n")).not.toContain("not shown");
});

it("shows security support near the selected identity even for a supported release", () => {
  const summary = happyFixture();
  const upstreamSupport = {
    product: "Django",
    line: "5.2",
    status: "SUPPORTED",
    endsOn: "2028-04-30",
    stale: false,
    securityEvidence: [
      { source: "https://endoflife.date/django", observedAt: "2026-06-01" },
    ],
  };
  summary.lifecycle = {
    findings: [],
    retainedWarnings: [],
    contentSafety: { filtered: false },
    upstreamSupport,
  };
  const text = formatPackageSummaryTerminal(summary, {
    terminalWidth: 40,
  }).replace(/\s+/g, " ");
  expect(text).toContain("Django 5.2 security support ends 2028-04-30.");
  expect(text).toContain("Source: endoflife.date");
  expect(text.indexOf("security support")).toBeLessThan(
    text.indexOf("Vulnerabilities"),
  );
  expect(buildPackageSummarySuccessPayload(summary).lifecycle).toEqual({
    upstreamSupport,
  });
  expect(
    formatPackageSummaryTerminal(summary, { terminalWidth: 24, verbose: true }),
  ).toContain("https://endoflife.date/django");
  summary.lifecycle.upstreamSupport = {
    ...upstreamSupport,
    product: "Express",
    line: "4",
    endsOn: null,
    securityEvidence: [],
    statusEvidence: [
      { source: "https://expressjs.com", observedAt: "2026-12-16" },
    ],
  };
  const undated = formatPackageSummaryTerminal(summary, {
    terminalWidth: 40,
  }).replace(/\s+/g, " ");
  expect(undated).toContain("Express 4 security support is active.");
  expect(undated).toContain("Source: expressjs.com");
  expect(undated).not.toContain("observed");
  expect(undated).not.toContain("date unknown");
  summary.lifecycle.upstreamSupport = upstreamSupport;
  upstreamSupport.stale = true;
  const stale = formatPackageSummaryTerminal(summary);
  expect(stale).toContain("unconfirmed");
  expect(stale).not.toContain("support ends");
  expect(stale).toContain("observed 2026-06-01");
});

it("explains a source disagreement without declaring incomplete coverage", () => {
  const fixture = happyFixture();
  fixture.package.name = "@scope/a-package-name-longer-than-forty-columns";
  fixture.security = {
    vulnerabilityCount: 1,
    hasCurrentVulnerabilities: true,
    assessmentStatus: "AFFECTED",
    assessmentComplete: true,
    assessmentReasons: ["REVIEWED_FIX_DISAGREEMENT", "FUTURE_REASON"],
  };
  for (const surface of ["cli", "mcp"] as const)
    for (const terminalWidth of [40, 80]) {
      const output = formatPackageSummaryTerminal(fixture, {
        surface,
        terminalWidth,
      });
      const text = output.replace(/\s+/g, " ");
      expect(
        text.split(
          "GitHub and the project disagree about fixes in this version.",
        ),
      ).toHaveLength(2);
      expect(output.split("\n")).toContain(
        surface === "cli"
          ? "githits pkg vulns npm:@scope/a-package-name-longer-than-forty-columns@4.18.2"
          : 'pkg_vulns target="npm:@scope/a-package-name-longer-than-forty-columns@4.18.2"',
      );
      expect(text).not.toMatch(
        /incomplete|FUTURE_REASON|could not be determined/,
      );
    }
});

describe("undecided advisory counts in overviews", () => {
  const reportWide = {
    check: "advisory_sources",
    reason: "provider_unavailable",
    message: "An advisory source was unavailable.",
    nextStep: "Retry later.",
  };
  const perAdvisory = {
    advisoryId: "CVE-A",
    check: "shipped_components",
    reason: "invalid_range",
    message: "CVE-A — The published range is invalid.",
    nextStep: "Check the publisher's ranges.",
  };
  const grouped = {
    advisoryCount: 4,
    check: "shipped_components",
    reason: "diverged_git_fix_boundary",
    message: "Four advisories need release evidence.",
    nextStep: "Check the publisher's releases.",
  };
  const row = (
    component: string,
    platform: string,
    unresolvedAdvisoryCount: number,
    continuingAdvisoryCount = 0,
  ) => ({
    component,
    componentVersion: "2.1.0",
    platform,
    unresolvedAdvisoryCount,
    continuingAdvisoryCount,
  });
  function fixture(
    counts: Pick<
      NonNullable<PackageSummary["security"]>,
      | "componentCoverage"
      | "undecidedOutsideComponentsCount"
      | "undecidedBundledAdvisoryCount"
      | "versionMatchedBundledAdvisoryCount"
      | "versionMatchedBundledSeveritySummary"
      | "affectedSeveritySummary"
      | "affectedMalwareCount"
    >,
    coverageGaps = [reportWide, perAdvisory, grouped],
  ): PackageSummary {
    const summary = happyFixture();
    summary.security = {
      vulnerabilityCount: 2,
      assessmentComplete: false,
      assessmentStatus: "AFFECTED",
      coverageGaps,
      unknownVulnerabilityCount: 0,
      ...counts,
    };
    return summary;
  }
  const render = (
    summary: PackageSummary,
    options: {
      surface?: "cli" | "mcp";
      verbose?: boolean;
      width?: number;
    } = {},
  ) =>
    formatPackageSummaryTerminal(summary, {
      surface: options.surface ?? "cli",
      verbose: options.verbose,
      terminalWidth: options.width ?? 120,
    });
  const pointer = {
    cli: "Reasons and IDs: githits pkg vulns 'npm:express@4.18.2' --verbose",
    mcp: 'Reasons and IDs: pkg_vulns target="npm:express@4.18.2" verbose=true',
  } as const;
  const findings = {
    cli: "Advisories and fixes: githits pkg vulns 'npm:express@4.18.2'",
    mcp: 'Advisories and fixes: pkg_vulns target="npm:express@4.18.2"',
  } as const;
  const statement = (n: number) =>
    `GitHits could not determine whether ${n} more bundled ${n === 1 ? "advisory applies" : "advisories apply"}.`;

  it.each([
    [
      { componentCoverage: [], undecidedOutsideComponentsCount: 1 },
      [
        "GitHits could not determine whether 1 advisory applies to the package or to bundled files it could not identify.",
      ],
    ],
    [
      {
        componentCoverage: [row("libfoo", "any", 8)],
        undecidedOutsideComponentsCount: 2,
        undecidedBundledAdvisoryCount: 8,
      },
      [
        statement(8),
        "GitHits could not determine whether 2 advisories apply to the package or to bundled files it could not identify.",
      ],
    ],
    [
      // A row with nothing undecided is not counted.
      {
        componentCoverage: [
          row("libfoo", "linux_x86_64", 1),
          row("libbar", "any", 0),
        ],
        undecidedOutsideComponentsCount: 0,
        undecidedBundledAdvisoryCount: 1,
      },
      [statement(1)],
    ],
  ] satisfies [Parameters<typeof fixture>[0], string[]][])(
    "states bundled and package counts apart: %o",
    (counts, expected) => {
      for (const surface of ["cli", "mcp"] as const) {
        const output = render(fixture(counts), { surface });
        const lines = getVulnerabilityLines(output).map((value) =>
          value.slice("Vulnerabilities  ".length),
        );
        // The default report has the reasons of the package's own advisories.
        const verboseCall = counts.componentCoverage?.length
          ? [pointer[surface]]
          : [];
        // The call keeps a row of its own, so it can be copied whole.
        expect(lines.filter((line) => /^Reasons and IDs/.test(line))).toEqual(
          verboseCall,
        );
        expect(lines.join(" ")).toStartWith(
          [
            "2 affect this version",
            findings[surface],
            ...expected,
            ...verboseCall,
            "All versions:",
          ].join(" "),
        );
        // One sentence and one call for the package's own advisories.
        expect(output).not.toMatch(
          /could not be evaluated for this version|Inspect undecided/,
        );
      }
    },
  );

  it("gives the default report call once when only the package's own advisories are undecided", () => {
    const summary = fixture({
      componentCoverage: [],
      undecidedOutsideComponentsCount: 1,
    });
    Object.assign(summary.security!, { vulnerabilityCount: 0 });
    for (const [surface, call] of [
      ["cli", "Reasons and IDs: githits pkg vulns 'npm:express@4.18.2'"],
      ["mcp", 'Reasons and IDs: pkg_vulns target="npm:express@4.18.2"'],
    ] as const) {
      const lines = render(summary, { surface })
        .split("\n")
        .map((line) => line.trim());
      expect(lines.filter((line) => line.includes("vulns"))).toEqual([call]);
    }
  });

  it("replaces advisory paragraphs with the counts and keeps report-wide checks verbatim", () => {
    const counts = {
      componentCoverage: [row("libfoo", "any", 8)],
      undecidedOutsideComponentsCount: 1,
      undecidedBundledAdvisoryCount: 8,
    };
    for (const verbose of [false, true]) {
      const text = render(fixture(counts), { verbose });
      expect(text).toContain(
        "An advisory source was unavailable. Retry later.",
      );
      expect(text).not.toMatch(
        /CVE-A|published range|Four advisories|Details:|undecided advisory checks/,
      );
    }
  });

  it("leaves a check about a counted component to verbose text", () => {
    const check = {
      ...reportWide,
      check: "shipped_components",
      message: "GitHits has no fix record for this build.",
      componentVersion: "2.1.0" as string | null,
    };
    const text = (
      component: string,
      verbose: boolean,
      componentVersion: string | null = "2.1.0",
    ) =>
      render(
        fixture(
          {
            componentCoverage: [row("libfoo", "any", 8)],
            undecidedOutsideComponentsCount: 0,
            undecidedBundledAdvisoryCount: 8,
          },
          [{ ...check, component, componentVersion } as typeof reportWide],
        ),
        { verbose },
      );
    expect(text("libfoo", false)).not.toContain(check.message);
    expect(text("libfoo", true)).toContain(`  libfoo 2.1.0: ${check.message}`);
    // The counted version may not be the one this check is about.
    for (const verbose of [false, true])
      expect(text("libfoo", verbose, null)).toContain(
        `Incomplete checks for bundled components\n  libfoo: ${check.message}`,
      );
    // Nothing else says that this component was not fully checked.
    expect(text("libbar", false)).toContain(
      `Incomplete checks for bundled components\n  libbar 2.1.0: ${check.message}`,
    );
  });

  // memray 1.21.0: the backend's combined count holds the same three.
  it.each([
    [0, 3],
    [2, 5],
  ])(
    "counts undecided bundled advisories once with %i outside components",
    (undecidedOutsideComponentsCount, unknownVulnerabilityCount) => {
      const summary = fixture(
        {
          componentCoverage: [
            row("OpenSSL", "manylinux_2_28_aarch64", 3),
            row("OpenSSL", "manylinux_2_28_x86_64", 3),
          ],
          undecidedOutsideComponentsCount,
          undecidedBundledAdvisoryCount: 3,
          affectedMalwareCount: 0,
          versionMatchedBundledAdvisoryCount: 0,
        },
        [],
      );
      Object.assign(summary.security!, {
        vulnerabilityCount: 74,
        unknownVulnerabilityCount,
      });
      for (const surface of ["cli", "mcp"] as const)
        for (const verbose of [false, true]) {
          const text = render(summary, { surface, verbose });
          expect(text.replace(/\s+/g, " ")).toContain(
            "could not determine whether 3 more bundled advisories apply",
          );
          expect(text).not.toMatch(/not be evaluated for|Inspect undecided/);
        }
    },
  );

  it("prints no statement or pointer when nothing is undecided", () => {
    const summary = fixture({
      componentCoverage: [row("libfoo", "any", 0)],
      undecidedOutsideComponentsCount: 0,
    });
    for (const surface of ["cli", "mcp"] as const) {
      const text = render(summary, { surface });
      expect(text).not.toMatch(/could not determine|Reasons and IDs|CVE-A/);
      expect(text).toContain(
        "An advisory source was unavailable. Retry later.",
      );
    }
  });

  it("prints only report-wide checks when no advisory is undecided", () => {
    const summary = fixture(
      { componentCoverage: [], undecidedOutsideComponentsCount: 0 },
      [
        reportWide,
        {
          ...reportWide,
          check: "repository",
          message: "The repository check failed.",
        },
      ],
    );
    const text = render(summary);
    expect(text).toContain("An advisory source was unavailable. Retry later.");
    expect(text).toContain("The repository check failed. Retry later.");
    expect(text).not.toContain("could not determine");
  });

  it("keeps the report pointer on one line at any width", () => {
    const summary = fixture({
      componentCoverage: [row("libfoo", "any", 8)],
      undecidedOutsideComponentsCount: 0,
      undecidedBundledAdvisoryCount: 8,
    });
    for (const surface of ["cli", "mcp"] as const) {
      const lines = render(summary, { surface, width: 40 }).split("\n");
      expect(lines.map((line) => line.trim())).toContain(pointer[surface]);
    }
  });

  describe("with the release counts of the vulnerability report", () => {
    const bands = { critical: 0, high: 0, medium: 0, low: 0, unscored: 0 };
    const field = (summary: PackageSummary, verbose = false): string =>
      vulnerabilityText(render(summary, { verbose })).replace(/\s+/g, " ");

    it.each([
      [
        40,
        { critical: 1, high: 23, medium: 8, low: 8 },
        0,
        "40 affect this version (1 critical, 23 high, 8 medium, 8 low)",
      ],
      [
        4,
        { high: 1, unscored: 1 },
        2,
        "4 affect this version (2 malware, 1 high, 1 unrated)",
      ],
      [1, {}, 1, "1 affects this version (1 malware)"],
      [0, {}, 0, "None confirmed to affect this version"],
    ])(
      "splits %i affected advisories by severity, malware first",
      (total, split, affectedMalwareCount, expected) => {
        const summary = fixture({
          affectedSeveritySummary: { ...bands, ...split },
          affectedMalwareCount,
        });
        summary.security!.vulnerabilityCount = total;
        for (const verbose of [false, true])
          expect(field(summary, verbose)).toStartWith(
            `${expected} ${total ? "Advisories and fixes:" : "All versions:"}`,
          );
      },
    );

    it("states the backend's undecided count, not the rows that hold affected advisories", () => {
      const summary = fixture({
        componentCoverage: [
          row("libfoo", "linux_x86_64", 7),
          row("libbar", "win_amd64", 3),
        ],
        undecidedOutsideComponentsCount: 2,
        undecidedBundledAdvisoryCount: 4,
      });
      for (const verbose of [false, true]) {
        const text = field(summary, verbose);
        expect(text).toContain(
          `GitHits could not determine whether 4 more bundled advisories apply. GitHits could not determine whether 2 advisories apply to the package or to bundled files it could not identify. ${pointer.cli}`,
        );
        // Row counts include affected advisories, so they would not add up.
        expect(text).not.toMatch(/linux_x86_64|\d undecided/);
      }
      summary.security!.vulnerabilityCount = 0;
      expect(field(summary)).toStartWith(
        `None confirmed to affect this version GitHits could not determine whether 2 advisories apply to the package or to bundled files it could not identify. ${pointer.cli}`,
      );
    });

    it.each([
      [1, "whether 1 more bundled advisory applies. "],
      // Only an affected advisory is still being checked.
      [0, "Advisories and fixes: githits pkg vulns 'npm:express@4.18.2' "],
    ])(
      "says apart from the count of %i that bundled checks are running",
      (undecidedBundledAdvisoryCount, before) => {
        // libfoo's advisory is affected and still checking; libbar's is
        // undecided and its checks have stopped.
        const text = field(
          fixture({
            componentCoverage: [
              row("libfoo", "any", 1, 1),
              row("libbar", "any", undecidedBundledAdvisoryCount),
            ],
            undecidedOutsideComponentsCount: 0,
            undecidedBundledAdvisoryCount,
          }),
        );
        expect(text).toContain(
          `${before}Some bundled checks are still running; read again later.`,
        );
        expect(text).not.toContain("still being checked");
      },
    );

    it("does not mention running checks when all have stopped", () => {
      expect(
        field(
          fixture({
            componentCoverage: [row("libfoo", "any", 2)],
            undecidedOutsideComponentsCount: 0,
            undecidedBundledAdvisoryCount: 2,
          }),
        ),
      ).not.toContain("still running");
    });

    describe("advisories that possibly affect bundled components", () => {
      const possible = (
        total: number,
        undecidedBundledAdvisoryCount: number,
        split: Partial<typeof bands>,
        continuing = 0,
      ): PackageSummary => {
        const summary = fixture({
          componentCoverage: [
            row("libfoo", "any", undecidedBundledAdvisoryCount, continuing),
          ],
          undecidedOutsideComponentsCount: 0,
          undecidedBundledAdvisoryCount,
          versionMatchedBundledAdvisoryCount: Object.values(split).reduce(
            (sum, n) => sum + n,
            0,
          ),
          versionMatchedBundledSeveritySummary: { ...bands, ...split },
        });
        summary.security!.vulnerabilityCount = total;
        return summary;
      };

      it.each([
        [
          36,
          { high: 16, medium: 11, low: 1, unscored: 2 },
          "30 more possibly affect bundled components (16 high, 11 medium, 1 low, 2 unrated). GitHits could not determine whether 6 other bundled advisories apply.",
        ],
        [
          2,
          { critical: 1 },
          "1 more possibly affects bundled components (1 critical). GitHits could not determine whether 1 other bundled advisory applies.",
        ],
        // Each undecided advisory is one of them.
        [
          2,
          { medium: 2 },
          "2 more possibly affect bundled components (2 medium).",
        ],
        [
          3,
          {},
          "GitHits could not determine whether 3 more bundled advisories apply.",
        ],
      ])("splits %i undecided advisories with %j", (count, split, expected) => {
        for (const verbose of [false, true])
          expect(field(possible(15, count, split), verbose)).toContain(
            `${findings.cli} ${expected} ${pointer.cli}`,
          );
      });

      it("starts the count and the undecided statement on their own lines", () => {
        const lines = render(possible(15, 36, { high: 30 }), { width: 80 })
          .split("\n")
          .map((line) => line.trim());
        expect(lines).toContain(
          "30 more possibly affect bundled components (30 high).",
        );
        expect(lines).toContain(
          "GitHits could not determine whether 6 other bundled advisories",
        );
      });

      it("keeps every band and the package's own count apart", () => {
        const summary = possible(15, 40, {
          critical: 1,
          high: 16,
          medium: 11,
          low: 1,
          unscored: 2,
        });
        summary.security!.undecidedOutsideComponentsCount = 3;
        summary.security!.unknownVulnerabilityCount = 5;
        for (const verbose of [false, true]) {
          const text = field(summary, verbose);
          expect(text).toContain(
            `${findings.cli} 31 more possibly affect bundled components (1 critical, 16 high, 11 medium, 1 low, 2 unrated). GitHits could not determine whether 9 other bundled advisories apply. GitHits could not determine whether 3 advisories apply to the package or to bundled files it could not identify. ${pointer.cli} All versions:`,
          );
          // The package's own undecided count already stands for these.
          expect(text).not.toContain("could not be evaluated");
        }
      });

      it.each([
        ["cli", false],
        ["cli", true],
        ["mcp", false],
        ["mcp", true],
      ] as const)(
        "leaves the other undecided advisories to the report when none is confirmed (%s, verbose=%s)",
        (surface, verbose) => {
          const text = (split: Partial<typeof bands>, continuing = 0) =>
            vulnerabilityText(
              render(possible(0, 36, split, continuing), { surface, verbose }),
            ).replace(/\s+/g, " ");
          const none = "None confirmed to affect this version";
          expect(text({ high: 30 })).toStartWith(
            `${none} 30 possibly affect bundled components (30 high). ${pointer[surface]} All versions:`,
          );
          expect(text({})).toStartWith(
            `${none} ${pointer[surface]} All versions:`,
          );
          expect(text({}, 1)).toStartWith(
            `${none} Some bundled checks are still running; read again later. ${pointer[surface]}`,
          );
        },
      );

      it("still says that checks are running when none is left to count", () => {
        expect(field(possible(15, 2, { low: 2 }, 1))).toContain(
          `(2 low). Some bundled checks are still running; read again later. ${pointer.cli}`,
        );
      });
    });

    it("counts advisories that only checks name", () => {
      const text = field(
        fixture({
          componentCoverage: [],
          undecidedOutsideComponentsCount: 0,
          undecidedBundledAdvisoryCount: 2,
        }),
      );
      expect(text).toContain(
        `whether 2 more bundled advisories apply. ${pointer.cli}`,
      );
    });

    it("prints no statement when every undecided row is about affected advisories, and keeps the component's check", () => {
      const message = "GitHits has no fix record for this build.";
      const text = render(
        fixture(
          {
            componentCoverage: [row("libfoo", "any", 2)],
            undecidedOutsideComponentsCount: 0,
            undecidedBundledAdvisoryCount: 0,
          },
          [
            {
              ...reportWide,
              check: "shipped_components",
              component: "libfoo",
              componentVersion: "2.1.0",
              message,
            } as typeof reportWide,
          ],
        ),
      );
      expect(text).not.toMatch(/could not determine|Reasons and IDs/);
      expect(text).toContain(`  libfoo 2.1.0: ${message}`);
    });

    it("keeps the counts in JSON, zeros included", () => {
      const counts = {
        affectedSeveritySummary: { highestScore: 7.5, ...bands, high: 2 },
        affectedMalwareCount: 0,
        undecidedBundledAdvisoryCount: 0,
        versionMatchedBundledAdvisoryCount: 0,
        versionMatchedBundledSeveritySummary: { highestScore: null, ...bands },
      };
      expect(
        buildPackageSummarySuccessPayload(fixture(counts)).vulnerabilities,
      ).toMatchObject(counts);
    });
  });

  it("renders every gap when the view selects no undecided counts", () => {
    const old = fixture({});
    for (const verbose of [false, true]) {
      const text = render(old, { verbose });
      expect(text).not.toMatch(/could not determine|Reasons and IDs/);
      expect(text.replace(/\s+/g, " ")).toContain(
        "The published range is invalid.",
      );
      expect(text).toContain("Four advisories need release evidence.");
    }
    expect(render(old, { verbose: true })).toContain(
      "Details: githits vulns CVE-A",
    );
    expect(buildPackageSummarySuccessPayload(old)).toEqual(
      buildPackageSummarySuccessPayload(
        fixture({
          componentCoverage: [row("libfoo", "any", 8)],
          undecidedOutsideComponentsCount: 1,
        }),
      ),
    );
  });
});

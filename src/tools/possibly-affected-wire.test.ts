import { expect, it, spyOn } from "bun:test";
import { stripVTControlCharacters } from "node:util";
import { PackageIntelligenceServiceImpl } from "@githits/core-internal";
import { pkgVulnsAction } from "../commands/pkg/vulns.js";
import {
  createMockPackageIntelligenceService,
  createMockTokenProvider,
} from "../services/test-helpers.js";
import { createParityMcpTool } from "./parity-test-helpers.js";

/**
 * The shape of a real PyPI release, over the service's own decoding. Its glibc
 * wheels have 39 advisories in range (32 OpenSSL, 7 Kerberos). Its musl wheels
 * have other versions: 9 of those 39 are confirmed there, and 6 more are
 * undecided. The package's own advisory is an alias of one of the 6, and two
 * components share another of them.
 */
const TARGET = "pypi:example@1.0.0";
const GLIBC = ["manylinux_2_28_aarch64", "manylinux_2_28_x86_64"];
const MUSL = ["musllinux_1_2_aarch64", "musllinux_1_2_x86_64"];
const ids = (prefix: string, count: number): string[] =>
  Array.from(
    { length: count },
    (_, index) => `CVE-2030-${prefix}${String(index).padStart(2, "0")}`,
  );
const OPENSSL = ids("1", 32);
const KERBEROS = ids("2", 7);
const OTHER = ids("3", 6);
const ALIAS = OTHER[0]!;
const NONE = {
  highestScore: null as number | null,
  critical: 0,
  high: 0,
  medium: 0,
  low: 0,
  unscored: 0,
};
const OPENSSL_SEVERITY = {
  highestScore: 8.8,
  critical: 0,
  high: 17,
  medium: 12,
  low: 1,
  unscored: 2,
};
const KERBEROS_SEVERITY = { ...NONE, highestScore: 8.6, high: 2, medium: 5 };

interface Request {
  query: string;
  variables: { scope?: string; minSeverity?: number };
}

/** A response with the fields the query selects, as the backend sends it. */
function respond({ query, variables }: Request): unknown {
  const bundled = query.includes("bundledAdvisoryGroups {");
  const json = query.includes("reasonCode");
  const coverage = (
    component: string,
    componentVersion: string,
    platform: string,
    undecided: string[],
    matched: string[],
    severity: typeof NONE,
  ) => ({
    component,
    componentVersion,
    platform,
    unresolvedAdvisoryCount: undecided.length,
    continuingAdvisoryCount: 0,
    ...(query.includes("reasons {")
      ? {
          reasons: [
            {
              ...(json && { reasonCode: "fixture" }),
              summary: "The build could not be matched.",
              nextStep: "Check the releases.",
              progress: "STOPPED",
              advisoryCount: undecided.length,
              advisoryIds: undecided,
            },
          ],
        }
      : { advisoryIds: undecided }),
    ...(query.includes("versionMatchedAdvisoryIds") && {
      versionMatchedAdvisoryIds: matched,
      versionMatchedSeveritySummary: severity,
    }),
    ...(query.includes("versionMatchedAdvisoryCount") && {
      versionMatchedAdvisoryCount: matched.length,
    }),
  });
  const group = (
    component: string,
    componentVersion: string,
    platform: string,
    advisories: string[],
  ) => ({
    component,
    componentVersion,
    platform,
    artifactPath: `${platform}.whl`,
    artifactDigest: `sha256:${"0".repeat(64)}`,
    matchBasis: "BINARY",
    memberPaths: ["example.libs/member.so"],
    uncertaintyFlags: [],
    upstreamCommit: null,
    advisoryCount: advisories.length,
    componentAdvisories: advisories.map((advisoryId) => ({
      advisoryId,
      severityScore: 7.5,
      severityType: "CVSS_V3",
      severityBand: "high",
    })),
    componentSeveritySummary: {
      ...NONE,
      highestScore: 7.5,
      high: advisories.length,
    },
  });
  const page = (entries: unknown[]) => ({
    entries,
    pageInfo: {
      hasNextPage: false,
      endCursor: null,
      totalCount: entries.length,
    },
  });
  const finding = (osvId: string, aliases: string[] = []) => ({
    osvId,
    relationship: "PACKAGE",
    assessmentComplete: true,
    summary: `Advisory ${osvId}.`,
    aliases,
    duplicateIds: [],
    severityScore: 7.5,
    severityType: "CVSS_V3",
    affectedVersionRanges: [],
    affectedVersionRangesCount: 0,
    affectedVersionRangesTruncated: false,
    fixedInVersions: [],
    publishedAt: null,
    modifiedAt: null,
    withdrawnAt: null,
    isMalicious: false,
    affectsInspectedVersion: true,
    assessmentStatus: "AFFECTED",
    assessmentReasons: [],
    matchedAffectedVersionRanges: [],
    sourceDetails: null,
    evidence: page([]),
  });
  const confirmed = [...KERBEROS, ...OPENSSL.slice(0, 2)];
  // The severity filter covers findings, not yet the version matches.
  const filtered =
    variables.minSeverity !== undefined && variables.minSeverity !== null;
  const affected = !variables.scope || variables.scope === "AFFECTED";
  return {
    data: {
      packageVulnerabilities: {
        package: { registry: "PYPI", name: "example", version: "1.0.0" },
        security: {
          assessmentStatus: filtered ? "NON_AFFECTING" : "AFFECTED",
          assessmentReasons: [],
          assessmentComplete: false,
          unknownVulnerabilityCount: 0,
          affectedVulnerabilityCount: filtered ? 0 : 1,
          nonAffectingVulnerabilityCount: 0,
          allVulnerabilityCount: filtered ? 0 : 1,
          currentVersionAffected: !filtered,
          upgradePaths: [],
          upgradePathDetails: [],
          corpusChecks: [],
          coverageGaps: [],
          componentCoverage: [
            ...GLIBC.flatMap((platform) => [
              coverage(
                "MIT Kerberos",
                "1.18.2",
                platform,
                KERBEROS,
                KERBEROS,
                KERBEROS_SEVERITY,
              ),
              coverage(
                "OpenSSL",
                "1.1.1k",
                platform,
                OPENSSL,
                OPENSSL,
                OPENSSL_SEVERITY,
              ),
            ]),
            ...MUSL.map((platform) =>
              coverage("MIT Kerberos", "1.21.3", platform, OTHER, [], NONE),
            ),
            // Another component shares one of the undecided IDs.
            coverage("OpenSSL", "3.5.10", MUSL[0]!, [OTHER[1]!], [], NONE),
          ],
          ...(bundled && {
            bundledAdvisoryGroups: filtered
              ? []
              : MUSL.flatMap((platform) => [
                  group("MIT Kerberos", "1.21.3", platform, KERBEROS),
                  group("OpenSSL", "3.5.10", platform, OPENSSL.slice(0, 2)),
                ]),
            bundledUpgradeGuidance: null,
          }),
          ...(query.includes("regularAffected:") && {
            regularAffected: { pageInfo: { totalCount: 1 } },
          }),
          advisories: page(
            affected && !filtered ? [finding("GHSA-direct", [ALIAS])] : [],
          ),
          related: page([]),
          ...(query.includes("bundledAdvisories:") && {
            bundledAdvisories: page(
              filtered ? [] : confirmed.map((id) => finding(id)),
            ),
          }),
        },
      },
    },
  };
}

function harness() {
  const requests: Request[] = [];
  const service = new PackageIntelligenceServiceImpl(
    "https://example.test/graphql",
    createMockTokenProvider(),
    (async (_input: unknown, init?: RequestInit) => {
      const request = JSON.parse(String(init?.body)) as Request;
      requests.push(request);
      return Response.json(respond(request));
    }) as unknown as typeof fetch,
  );
  return {
    requests,
    async cli(
      options: Parameters<typeof pkgVulnsAction>[1] = {},
    ): Promise<string> {
      const writes: string[] = [];
      const add = (...parts: unknown[]) => {
        writes.push(parts.join(" "));
        return true;
      };
      const spies = [
        spyOn(process.stdout, "write").mockImplementation(add),
        spyOn(console, "log").mockImplementation(add),
      ];
      const previous = process.exitCode ?? 0;
      try {
        await pkgVulnsAction(TARGET, options, {
          ...createCliDeps(),
          packageIntelligenceService: service,
        });
      } finally {
        for (const spy of spies) spy.mockRestore();
        process.exitCode = previous;
      }
      return stripVTControlCharacters(writes.join(""));
    },
    async mcp(args: Record<string, unknown> = {}): Promise<string> {
      const result = await createParityMcpTool("pkg_vulns", {
        packageIntelligenceService: service,
      }).handler({ target: TARGET, ...args }, {});
      expect(result.isError).toBeUndefined();
      return result.content[0]?.text ?? "";
    },
  };
}
const createCliDeps = () => ({
  packageIntelligenceService: createMockPackageIntelligenceService(),
  codeNavigationUrl: "https://example.test",
  hasValidToken: true,
  mcpUrl: "https://mcp.example.com",
});
const flat = (text: string): string => text.replace(/\s+/g, " ");

const ROWS = [
  `Possibly affected bundled components Not confirmed: published version ranges include these versions, but GitHits could not confirm that the shipped code is affected.`,
  `OpenSSL 1.1.1k (${GLIBC.join(", ")}): 32 advisories, 17 high, 12 medium, 1 low, 2 unrated (highest 8.8)`,
  `MIT Kerberos 1.18.2 (${GLIBC.join(", ")}): 7 advisories, 2 high, 5 medium (highest 8.6)`,
];

it("lists 39 version matches, 9 of them confirmed on other platforms, and counts each advisory once", async () => {
  const h = harness();
  for (const output of [await h.cli(), await h.mcp()]) {
    const text = flat(output);
    // 7 and 2 confirmed on musl; the matches do not add to that count.
    expect(text).toContain("1 advisory affects the package itself");
    expect(text).toContain("9 affect bundled components");
    expect(text).toContain(ROWS.join(" "));
    // Of the 6 left, one is the package's own under another name.
    expect(text).toContain(
      `GitHits could not determine whether 5 other bundled advisories apply on ${MUSL.join(", ")}.`,
    );
    expect(text).toContain("Reasons and IDs: ");
    const [, section] = text.split("Possibly affected bundled components");
    expect(section).not.toMatch(/CVE-/);
  }
  for (const output of [
    await h.cli({ verbose: true }),
    await h.mcp({ verbose: true }),
  ]) {
    const text = flat(output);
    expect(text).toContain(`${ROWS[1]} IDs: ${OPENSSL.join(", ")}`);
    expect(text).toContain(`${ROWS[2]} IDs: ${KERBEROS.join(", ")}`);
    expect(text).toContain("The build could not be matched.");
  }
});

it("keeps every version match in JSON on both surfaces", async () => {
  const h = harness();
  const cli = JSON.parse(await h.cli({ json: true, verbose: true }));
  const mcp = JSON.parse(await h.mcp({ format: "json", verbose: true }));
  expect(cli).toEqual(mcp);
  const rows = cli.summary.componentCoverage;
  expect(rows).toHaveLength(7);
  expect(rows).toContainEqual(
    expect.objectContaining({
      component: "OpenSSL",
      platform: GLIBC[0],
      versionMatchedAdvisoryCount: 32,
      versionMatchedAdvisoryIds: OPENSSL,
      versionMatchedSeveritySummary: OPENSSL_SEVERITY,
    }),
  );
  // A checked row without a match says so.
  expect(rows).toContainEqual(
    expect.objectContaining({
      componentVersion: "1.21.3",
      platform: MUSL[0],
      versionMatchedAdvisoryCount: 0,
      versionMatchedAdvisoryIds: [],
    }),
  );
});

it("says on both surfaces that a severity filter does not cover the matches", async () => {
  const h = harness();
  for (const output of [
    await h.cli({ severity: "critical" }),
    await h.mcp({ min_severity: "critical" }),
  ]) {
    const text = flat(output);
    expect(text).toContain(
      "39 advisories of any severity possibly affect bundled components.",
    );
    expect(text).toContain("32 advisories of any severity, 17 high");
    expect(text).toContain("7 advisories of any severity, 2 high");
  }
  for (const { variables } of h.requests) expect(variables.minSeverity).toBe(9);
});

it.each(["unknown", "non_affecting"])(
  "leaves the section out of text for scope %s, which hides bundled components",
  async (scope) => {
    const h = harness();
    for (const verbose of [false, true])
      for (const output of [
        await h.cli({ scope, verbose }),
        await h.mcp({ advisory_scope: scope, verbose }),
      ]) {
        expect(output).not.toMatch(/possibly affect/i);
        // They stay in the count, without the 9 confirmed on other platforms.
        // The package's own advisory is not listed here, so nothing says that
        // one of the 36 is the same.
        expect(flat(output)).toMatch(
          /could not determine whether 36 bundled advisories apply/,
        );
      }
    for (const { query } of h.requests)
      expect(query).not.toContain("versionMatched");
  },
);

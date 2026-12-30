import { describe, expect, it } from "bun:test";
import {
  type BundledAdvisoryGroup,
  type PackageIntelligenceService,
  PackageIntelligenceServiceImpl,
  type VulnerabilityCoverageGap,
  type VulnerabilityReport,
} from "@githits/core-internal";
import { verifiedPaths } from "../../../core-internal/src/services/upgrade-path-test-helpers.js";
import { scopedUpgradeOutcome } from "./bundled-upgrades.js";
import captures from "./fixtures/platform-rows.json" with { type: "json" };
import {
  prepareVulnerabilityBatch,
  renderVulnerabilityBatch,
} from "./package-vulnerabilities-batch.js";
import { formatPackageVulnerabilitiesTerminal } from "./package-vulnerabilities-response.js";
import {
  everyPlatformLines,
  foldRows,
  mergePlatforms,
  platformNames,
} from "./platform-rows.js";

/** Real records of releases that ship a wheel per platform, text selection. */
type Name = keyof typeof captures.compact;
type Change = (security: NonNullable<VulnerabilityReport["security"]>) => void;
const X86 = "manylinux_2_28_x86_64";
const X86_OLD = "manylinux_2_17_x86_64";
const ARM = "manylinux_2_28_aarch64";
const MUSL = "musllinux_1_2_x86_64";

async function report(
  name: Name,
  /** Checks to add to the record. */
  gaps: VulnerabilityCoverageGap[] = [],
  change?: Change,
): Promise<VulnerabilityReport> {
  const [packageName = "", version] = name.split("@");
  const service = new PackageIntelligenceServiceImpl(
    "https://service.example",
    { getToken: async () => "test", forceRefresh: async () => "test" } as never,
    (async () =>
      Response.json({
        data: captures.compact[name],
      })) as unknown as typeof fetch,
  );
  const value = await service.packageVulnerabilities({
    registry: "PYPI",
    packageName,
    version,
    bundledGuidanceView: "text",
    compactEvidence: true,
  });
  value.security?.coverageGaps?.push(...gaps);
  if (value.security) change?.(value.security);
  return value;
}

const flat = (text: string): string => text.replace(/\s+/g, " ");

async function single(
  name: Name,
  surface: "cli" | "mcp" = "cli",
  gaps?: VulnerabilityCoverageGap[],
  change?: Change,
): Promise<string> {
  return flat(
    formatPackageVulnerabilitiesTerminal(await report(name, gaps, change), {
      surface,
      terminalWidth: 100,
    }),
  );
}

/** The same release as one target of a batch. */
async function batch(
  name: Name,
  surface: "cli" | "mcp" = "cli",
  gaps?: VulnerabilityCoverageGap[],
  change?: Change,
  verbose = false,
) {
  const { package: pkg, security } = await report(name, gaps, change);
  const service = {
    packageVulnerabilitiesBatch: async () => [
      {
        assessment: {
          ...security,
          version: pkg?.version,
          assessmentStatus: security?.assessmentStatus?.toLowerCase(),
          affectedVulnerabilityCount: 0,
          findings: [],
          upgradePaths: [],
          bundledUpgradeGuidance: security?.bundledUpgradeGuidance && {
            ...security.bundledUpgradeGuidance,
            coverageGaps: [],
            candidates: security.bundledUpgradeGuidance.candidates.map(
              (candidate) => ({ ...candidate, coverageGaps: [] }),
            ),
          },
          bundledAdvisoryGroups: security?.bundledAdvisoryGroups?.map((g) => ({
            ...g,
            advisoryIds: g.componentAdvisories.map((row) => row.advisoryId),
            componentSeveritySummary: {
              highestScore: Math.max(
                ...g.componentAdvisories.map((row) => row.severityScore ?? 0),
              ),
            },
          })),
        },
      },
    ],
  } as unknown as PackageIntelligenceService;
  const { output } = await renderVulnerabilityBatch(
    service,
    prepareVulnerabilityBatch([`pypi:${name}`], { verbose }),
    { surface, width: 100 },
  );
  return flat(output);
}

describe("rows that name no platform", () => {
  const line = "A row without platforms covers every checked platform.";

  it("are explained where other rows name theirs", async () => {
    expect(everyPlatformLines(["", ARM])).toEqual([`  ${line}`]);
    expect(everyPlatformLines(["", ""])).toEqual([]);
    expect(everyPlatformLines([X86, ARM])).toEqual([]);
    for (const text of [
      await single("memray@1.21.0"),
      await batch("memray@1.21.0"),
      await batch("memray@1.21.0", "mcp", [], undefined, true),
    ])
      expect(text.split(line)).toHaveLength(2);
  });

  it("are explained once per report, however the text wraps", () => {
    expect(everyPlatformLines(["", ARM], `  ${line}`)).toEqual([]);
    expect(
      everyPlatformLines(
        ["", ARM],
        `  ${line.replace("covers ", "covers\n  ")}`,
      ),
    ).toEqual([]);
  });
});

describe("platform rows (real dev records)", () => {
  it.each(["cli", "mcp"] as const)(
    "%s: lxml counts the libraries of each wheel apart where they differ",
    async (surface) => {
      const others = `${ARM}, ${MUSL}`;
      const text = await single("lxml@6.2.1", surface);
      for (const row of [
        `libxml2 2.14.6 (${others}): 20 advisories,`,
        `CVE-2025-8732 ${X86}: 19 of these advisories (highest 9.1), all but CVE-2026-86143 libxslt`,
        `libxslt 1.1.43 (${others}): 3 advisories, 1 high, 1 medium, 1 low (highest 7.5) IDs: CVE-2025-7424, CVE-2025-10911, CVE-2025-11731`,
        `libxslt 1.1.43 (${X86}): 1 advisory, 1 medium (highest 5.5) IDs: CVE-2025-10911`,
        // Alike on every wheel, so neither names a platform.
        "Vendor patches not checked for libxml2 2.14.6, libxslt 1.1.43.",
        // A fourth affects libxslt.
        "GitHits could not determine whether 3 more bundled advisories apply. Reasons",
        // No newer release holds for every wheel; nothing else is said.
        "No upgrade is available: there is no newer stable lxml release. Advisory",
      ])
        expect(text).toContain(row);
      expect(text).not.toContain("replacement checks");
      const many = await batch("lxml@6.2.1", surface);
      for (const row of [
        `libxml2 2.14.6 (${others}): 20 advisories, `,
        `${X86}: 19 of these advisories (highest 9.1), all but CVE-2026-86143 libxslt`,
        `libxslt 1.1.43 (${others}): 3 advisories, `,
        `libxslt 1.1.43 (${X86}): 1 advisory, `,
        "Vendor patches not checked for libxml2 2.14.6, libxslt 1.1.43.",
        "GitHits could not determine whether 3 more bundled advisories apply. Reasons",
      ])
        expect(many).toContain(row);
    },
  );

  it("memray names platforms only for the library that differs", async () => {
    const text = await single("memray@1.21.0");
    for (const row of [
      `curl 8.14.1 (${MUSL}): 54 advisories,`,
      `(highest 9.8) Verified distribution build: alpine:3.22 libcurl 8.14.1-r4 (x86_64) IDs:`,
      `curl 8.23.0 (${X86}): 19 advisories,`,
      "OpenSSL 3.5.9: 15 advisories,",
      "Vendor patches not checked for curl 8.23.0, OpenSSL 3.5.9.",
      `whether 3 more bundled advisories apply on ${X86}. Reasons`,
    ])
      expect(text).toContain(row);
    // The wheel GitHits could not check has the backend's line, once.
    expect(text.match(new RegExp(ARM, "g"))).toHaveLength(1);
    expect(text).toContain(
      `Incomplete checks for this release ${ARM}: This AArch64 wheel contains a bundled library`,
    );
    const many = await batch("memray@1.21.0");
    expect(many).toContain(`curl 8.14.1 (${MUSL}): 54 advisories, `);
    expect(many).toContain(`curl 8.23.0 (${X86}): 19 advisories, `);
    expect(many).toContain("OpenSSL 3.5.9: 15 advisories, ");
  });

  it("psycopg2-binary keeps each wheel's Kerberos build with its own row", async () => {
    const text = await single("psycopg2-binary@2.9.13");
    for (const row of [
      `MIT Kerberos 1.21.3 (${MUSL}): 13 advisories, 4 high, 9 medium (highest 8.6) Verified distribution build: alpine:3.22 krb5-libs 1.21.3-r0 (x86_64)`,
      `MIT Kerberos 1.15.1 (${X86_OLD}): 12 advisories, 3 high, 9 medium (highest 8.6) Verified distribution build: centos:7 krb5-libs 0:1.15.1-55.el7_9 (x86_64)`,
      `whether 16 more bundled advisories apply: 14 on ${X86_OLD}; 6 on ${MUSL}.`,
    ])
      expect(text).toContain(row);
  });

  it.each([single, batch])(
    "sets the count apart from undecided advisories listed above it (%p)",
    async (render) => {
      const gap = {
        check: "shipped_components",
        reason: "fixture",
        message: "Fixture message.",
        nextStep: "Fixture step.",
        progress: "STOPPED",
        advisoryId: "CVE-2030-1",
        undecidedAdvisoryIds: ["CVE-2030-1"],
        // No row has this component.
        component: "libother",
      } as VulnerabilityCoverageGap;
      for (const surface of ["cli", "mcp"] as const) {
        const text = await render("psycopg2-binary@2.9.13", surface, [gap]);
        expect(text).toMatch(
          /1 undecided advisory .*Fixture message\..* could not determine whether 16 other bundled advisories apply: 14 on /,
        );
      }
    },
  );

  it("still names an upgrade for every platform after one compared on a single wheel", async () => {
    const { security, ...rest } = await report("psycopg2-binary@2.9.10");
    const guidance = security?.bundledUpgradeGuidance;
    if (!security || !guidance) throw new Error("No upgrade in the fixture");
    const text = flat(
      formatPackageVulnerabilitiesTerminal(
        {
          ...rest,
          security: {
            ...security,
            ...verifiedPaths("2.9.13"),
            bundledUpgradeGuidance: {
              ...guidance,
              candidates: guidance.candidates.map((candidate) => ({
                ...candidate,
                status: "VERIFIED",
              })),
            },
          },
        },
        { terminalWidth: 100 },
      ),
    );
    expect(text).toMatch(
      new RegExp(
        `${X86_OLD}: Upgrade to 2\\.9\\.13 .*Upgrade to 2\\.9\\.13 fixes all of these advisories\\.`,
      ),
    );
    expect(text).toContain("--to '2.9.13'");
  });

  it.each([single, batch])(
    "names the compared platform when one file covers several (%p)",
    async (render) => {
      const text = await render(
        "psycopg2-binary@2.9.10",
        "cli",
        [],
        (security) => {
          const group = security.bundledAdvisoryGroups?.find(
            (g) => g.component === "OpenSSL",
          );
          if (!group) throw new Error("No group in the fixture");
          const candidate = security.bundledUpgradeGuidance?.candidates[0];
          security.bundledAdvisoryGroups = [
            {
              ...group,
              platform: "any",
              replacementCheck: {
                verifiedVersions: [candidate?.version ?? ""],
                verifiedProfiles: ["linux-x64"],
                unverifiedProfiles: ["linux-arm64"],
                message: "Fixture: Arm not checked.",
              },
            },
          ];
        },
      );
      expect(text).toMatch(
        / Linux x64: (?:(?!Fixture).)*Upgrade to 2\.9\.13 (?:(?!Fixture).)*Fixture: Arm not checked\./,
      );
    },
  );

  it.each([single, batch])(
    "names the platform whose vendor patches are not checked when only the flag differs (%p)",
    async (render) => {
      for (const counted of [false, true])
        expect(
          await render("lxml@6.2.1", "cli", [], (security) => {
            const group = security.bundledAdvisoryGroups?.find(
              (g) => g.component === "libxslt" && g.platform === X86,
            );
            if (!group) throw new Error("No group in the fixture");
            const flags = [["DOWNSTREAM_PATCH_STATE"], []];
            security.bundledAdvisoryGroups = [X86, ARM].map((platform, i) => ({
              ...group,
              platform,
              uncertaintyFlags: flags[i] ?? [],
            }));
            security.componentCoverage = counted
              ? security.componentCoverage?.flatMap((row) =>
                  row.component === "libxslt" && row.platform !== MUSL
                    ? {
                        ...row,
                        memberCount: 1,
                        uncheckedVendorPatchMemberCount:
                          row.platform === X86 ? 1 : 0,
                      }
                    : [],
                )
              : [];
          }),
        ).toContain(
          `Vendor patches not checked for libxslt 1.1.43 (${X86}). libxslt 1.1.43: 1 advisory`,
        );
    },
  );

  describe.each([single, batch])("rows of one version (%p)", (render) => {
    type Group = NonNullable<
      Parameters<Change>[0]["bundledAdvisoryGroups"]
    >[number];
    const advisory = (id: string, severityScore: number) => ({
      advisoryId: id,
      severityScore,
      severityBand: severityScore >= 9 ? "CRITICAL" : "MEDIUM",
    });
    const [a, b, c, d, e] = [9.5, 6, 6, 6, 6].map((score, i) =>
      advisory(`CVE-2030-${i + 1}`, score),
    ) as [ReturnType<typeof advisory>, ...ReturnType<typeof advisory>[]];
    /** libxslt with these advisories per platform; `flagged` ones are optional. */
    const rows = (
      platforms: Record<string, unknown[]>,
      gaps: object[] = [],
      flagged?: string,
      change?: Change,
    ) =>
      render("lxml@6.2.1", "cli", gaps as VulnerabilityCoverageGap[], (s) => {
        const group = s.bundledAdvisoryGroups?.find(
          (g) => g.component === "libxslt",
        );
        s.componentCoverage = [];
        s.bundledAdvisoryGroups = Object.entries(platforms).map(
          ([platform, list]) =>
            ({
              ...group,
              platform,
              componentAdvisories: list,
              advisoryCount: list.length,
              uncertaintyFlags:
                platform === flagged ? ["OPTIONAL_FEATURE_APPLICABILITY"] : [],
            }) as Group,
        );
        change?.(s);
      });

    it("folds a row into the one that has most of the same advisories", async () => {
      const text = await rows({ [ARM]: [a, b, c], [X86]: [b, c] });
      // Its own highest score, not the larger row's.
      expect(text).toContain(
        `libxslt 1.1.43 (${ARM}): 3 advisories, 1 critical, 2 medium (highest 9.5) IDs: CVE-2030-1, CVE-2030-2, CVE-2030-3 ${X86}: 2 of these advisories (highest 6), all but CVE-2030-1`,
      );
      expect(text.match(/CVE-2030-2\b/g)).toHaveLength(1);
      expect(text).not.toContain("not affected");
    });

    it("keeps rows apart when each has its own advisories, or most are missing", async () => {
      for (const small of [[b, c, e], [a], [a, b]])
        expect(await rows({ [ARM]: [a, b, c, d], [X86]: small })).toContain(
          `libxslt 1.1.43 (${X86}): ${small.length} `,
        );
    });

    it("keeps rows apart when flags the text does not place differ", async () => {
      expect(
        await rows({ [ARM]: [a, b, c], [X86]: [b, c] }, [], undefined, (s) => {
          for (const group of s.bundledAdvisoryGroups ?? [])
            if (group.platform === X86)
              group.uncertaintyFlags = ["FUTURE_FLAG"];
        }),
      ).toContain(`libxslt 1.1.43 (${X86}): 2 advisories`);
    });

    it("lists the advisories once when only one platform needs an optional feature", async () => {
      const text = await rows({ [ARM]: [a, b, c], [X86]: [a, b, c] }, [], X86);
      expect(text).toContain("libxslt 1.1.43: 3 advisories");
      expect(text.split("CVE-2030-2")).toHaveLength(2);
      expect(text).toContain(
        `On ${X86}: 3 advisories require an optional feature that may be disabled.`,
      );
      expect(await rows({ [ARM]: [a], [X86]: [a] }, [], X86)).toContain(
        `On ${X86}: 1 advisory requires an optional feature that may be disabled.`,
      );
      // Without a platform to name, the row above has the count.
      expect(
        await rows({ [ARM]: [a, b], [X86]: [a, b] }, [], ARM, (s) => {
          for (const group of s.bundledAdvisoryGroups ?? [])
            group.uncertaintyFlags = ["OPTIONAL_FEATURE_APPLICABILITY"];
        }),
      ).toContain(" Requires an optional feature that may be disabled.");
    });

    it("names the fewer advisories where only some need an optional feature", async () => {
      const split = (optional: string[], always: string[]) =>
        rows(
          { [ARM]: optional as never, [X86]: always as never },
          [],
          ARM,
          (s) => {
            for (const group of s.bundledAdvisoryGroups ?? [])
              group.platform = X86;
          },
        );
      expect(await split([a] as never, [b, c] as never)).toContain(
        "CVE-2030-1 requires an optional feature that may be disabled.",
      );
      expect(await split([a, b] as never, [c] as never)).toContain(
        "All but CVE-2030-3 require an optional feature that may be disabled.",
      );
      // An advisory another group lists without the flag needs no feature.
      expect(await split([a] as never, [a, b, c] as never)).not.toContain(
        "optional feature",
      );
    });

    it("gives a folded row its own optional-feature caveat", async () => {
      const text = await rows({ [ARM]: [a], [X86]: [b, c] }, [], X86, (s) => {
        // The larger row also has b and c, but not every advisory needs it.
        const [arm, x86] = s.bundledAdvisoryGroups ?? [];
        if (arm && x86)
          s.bundledAdvisoryGroups = [arm, { ...x86, platform: ARM }, x86];
      });
      expect(text).toContain(
        `IDs: CVE-2030-1, CVE-2030-2, CVE-2030-3 All but CVE-2030-1 require an optional feature that may be disabled. ${X86}: 2 of these advisories (highest 6), all but CVE-2030-1 Requires an optional feature that may be disabled.`,
      );
    });

    it("names the origins of folded and larger rows where they differ", async () => {
      const row = (platform: string, version: string) => ({
        component: "libxslt",
        componentVersion: "1.1.43",
        platform,
        unresolvedAdvisoryCount: 0,
        continuingAdvisoryCount: 0,
        reasons: [],
        distributionOrigins: [
          {
            evidenceKind: "VERIFIED_BUILD",
            distribution: "alpine",
            stream: "alpine:3.22",
            packageName: "libxslt",
            release: version,
            architecture: "x86_64",
          },
        ],
      });
      const origins = async (arm: string, x86: string) =>
        rows({ [ARM]: [a, b, c], [X86]: [b, c] }, [], undefined, (s) => {
          s.componentCoverage = [row(ARM, arm), row(X86, x86)] as never;
        });
      const build = (version: string) =>
        `Verified distribution build: alpine:3.22 libxslt ${version} (x86_64)`;
      expect(await origins("1-r0", "1-r1")).toContain(
        `(highest 9.5) ${ARM}: ${build("1-r0")} ${X86}: ${build("1-r1")} IDs:`,
      );
      expect(await origins("1-r0", "1-r0")).toContain(
        `(highest 9.5) ${build("1-r0")} IDs:`,
      );
    });

    it("keeps versions apart", async () => {
      const text = await rows(
        { [ARM]: [a, b, c], [X86]: [b, c] },
        [],
        undefined,
        (s) => {
          const x86 = s.bundledAdvisoryGroups?.[1];
          if (x86) x86.componentVersion = "1.1.44";
        },
      );
      expect(text).toContain(`libxslt 1.1.44 (${X86}): 2 advisories`);
      expect(text).not.toContain("of these advisories");
    });

    it("lists folded rows by severity and what each lacks as the larger row does", async () => {
      const [f, g] = [advisory("CVE-2030-6", 9.8), advisory("CVE-2030-7", 7)];
      const text = await rows({
        [ARM]: [a, b, c, d, e, f, g],
        // More advisories, but less severe.
        [MUSL]: [b, c, d, e, g],
        [X86]: [b, c, d, f],
      });
      expect(text).toContain(
        `${X86}: 4 of these advisories (highest 9.8), all but CVE-2030-1, CVE-2030-7, CVE-2030-5 ${MUSL}: 5 of these advisories (highest 7), all but CVE-2030-6, CVE-2030-1`,
      );
    });

    it("keeps each check with the row of its platform", async () => {
      const check = (platform: string) => ({
        check: "shipped_components",
        reason: "fixture",
        message: "Fixture check.",
        nextStep: "Fixture step.",
        progress: "STOPPED",
        component: "libxslt",
        componentVersion: "1.1.43",
        platform,
      });
      const platforms = { [ARM]: [a, b, c], [X86]: [b, c] };
      expect(await rows(platforms, [check(ARM)])).toContain(
        `Check incomplete (${ARM}): Fixture check. Fixture step. ${X86}: 2 of these advisories`,
      );
      expect(await rows(platforms, [check(X86)])).toContain(
        `Check incomplete (${X86}): Fixture check. Fixture step. ${X86}: 2 of these advisories`,
      );
      // The same text on both is about the row and the one under it.
      const both = await rows(platforms, [check(ARM), check(X86)]);
      expect(both.match(/Check incomplete/g)).toHaveLength(1);
      expect(both).toContain(
        `Check incomplete: Fixture check. Fixture step. ${X86}: 2 of these advisories`,
      );
    });
  });

  it("folds in a verbose batch too", async () => {
    expect(await batch("lxml@6.2.1", "cli", [], undefined, true)).toContain(
      `${X86}: 19 of these advisories (highest 9.1), all but CVE-2026-86143`,
    );
  });

  it("gives a folded row its own upstream fixes", async () => {
    const text = await single("lxml@6.2.1", "cli", [], (s) => {
      const group = s.bundledAdvisoryGroups?.find(
        (g) => g.component === "libxslt",
      );
      const guidance = s.bundledUpgradeGuidance;
      if (!group || !guidance) throw new Error("Not in the fixture");
      const list = (ids: number[]) =>
        ids.map((id) => ({
          advisoryId: `CVE-2030-${id}`,
          severityScore: 6,
          severityBand: "MEDIUM",
        }));
      s.componentCoverage = [];
      s.bundledAdvisoryGroups = [
        { ...group, platform: ARM, componentAdvisories: list([1, 2, 3]) },
        { ...group, platform: X86, componentAdvisories: list([2, 3]) },
      ] as never;
      const release = { component: "libxslt", newestRelease: "1.3" };
      guidance.upstreamReleases = [
        {
          ...release,
          fixedRelease: "1.2",
          advisoryIds: ["CVE-2030-2", "CVE-2030-3"],
        },
        { ...release, fixedRelease: null, advisoryIds: ["CVE-2030-1"] },
      ];
    });
    expect(text).toContain(
      "Upstream: 2 fixed in 1.2, 1 not fixed through 1.3 IDs:",
    );
    expect(text).toContain(
      `${X86}: 2 of these advisories (highest 6), all but CVE-2030-1 Upstream: 2 fixed in 1.2`,
    );
  });

  it("folds under the larger row with the fewest others to name", () => {
    const row = (name: string, ids: string, version = "1") => ({
      name,
      version,
      advisories: new Map([...ids].map((id) => [id, ""])),
    });
    const fold = (rows: ReturnType<typeof row>[]) =>
      foldRows(rows, (r) => r).map(({ row: r, folded }) => [
        r.name,
        ...folded.map((f) => f.name),
      ]);
    // Neither x nor y holds the other; z is in both.
    expect(
      fold([row("x", "abcdef"), row("y", "abcdg"), row("z", "abcd")]),
    ).toEqual([["x"], ["y", "z"]]);
    // A row that is itself folded holds none.
    expect(
      fold([row("z", "abcd"), row("y", "abcde"), row("x", "abcdef")]),
    ).toEqual([["x", "z", "y"]]);
    expect(fold([row("x", "abc"), row("z", "ab", "2")])).toEqual([
      ["x"],
      ["z"],
    ]);
  });

  it("pyodbc, complete on every wheel, names none", async () => {
    const text = await single("pyodbc@5.5.0");
    expect(text).toContain("No known advisories affect this version.");
    expect(text).not.toContain("linux");
  });

  it.each([single, batch])(
    "scopes the upgrade comparison to the wheel it was made with (%p)",
    async (render) => {
      expect(await render("psycopg2-binary@2.9.10")).toContain(
        `${X86_OLD}: Upgrade to 2.9.13 fixes 26 of 48 bundled advisories and adds 17; 2.9.11 fixes 8 of 48 and adds 42. Same-platform replacement checks for linuxmusl-x64 are not available yet.`,
      );
    },
  );

  it("keeps the upstream fix hint for a library that no upgrade was compared with", async () => {
    const value = await report("lxml@6.2.1", [], (s) => {
      const [first] = s.bundledAdvisoryGroups ?? [];
      if (!first) throw new Error("Not in the fixture");
      const group = (
        component: string,
        platform: string,
        profile: string,
        score: number,
      ) => ({
        ...first,
        component,
        platform,
        artifactPath: `/${platform}.whl`,
        matchBasis: "LINKED_CODE",
        uncertaintyFlags: [],
        upstreamCommit: null,
        memberPaths: [`${component}.so`],
        componentSeveritySummary: {
          highestScore: score,
          critical: 0,
          high: 0,
          medium: 1,
          low: 0,
          unscored: 0,
        },
        advisoryCount: 1,
        componentAdvisories: [
          {
            advisoryId: `CVE-${component}`,
            severityScore: score,
            severityBand: "MEDIUM",
          },
        ],
        replacementCheck: {
          verifiedVersions: [],
          verifiedProfiles: [],
          unverifiedProfiles: [profile],
          message: null,
        },
      });
      const release = (component: string) => ({
        component,
        advisoryIds: [`CVE-${component}`],
        fixedRelease: "1.2",
        newestRelease: "1.3",
        checkedAt: "2026-12-15T00:00:00Z",
      });
      s.componentCoverage = [];
      s.coverageGaps = [];
      // Only x86-64 was compared, so liba has no upgrade row.
      s.bundledAdvisoryGroups = [
        group("liba", ARM, "linux-arm64", 6),
        group("libb", X86, "linux-x64", 5),
      ] as never;
      s.bundledUpgradeGuidance = {
        status: "NO_VERIFIED_REPLACEMENT",
        coverageGaps: [],
        upstreamReleases: [release("liba"), release("libb")],
        candidates: [
          {
            version: "9.0",
            status: "PARTIAL",
            packageCheck: "NON_AFFECTING",
            coverageGaps: [],
            components: [
              {
                component: "libb",
                installedVersions: ["1"],
                candidateVersions: ["1.2"],
                clearedAdvisoryCount: 1,
                remainingAdvisoryIds: [],
                unresolvedAdvisoryIds: [],
                introducedAdvisoryIds: ["CVE-new"],
                unresolvedCandidateAdvisoryIds: [],
              },
            ],
          },
        ],
      } as never;
    });
    const lines = formatPackageVulnerabilitiesTerminal(value, {
      surface: "cli",
      verbose: true,
      terminalWidth: 200,
    }).split("\n");
    const hint =
      "    An upstream fix helps only once this package ships a build that includes it.";
    expect(lines.filter((line) => line === hint)).toHaveLength(1);
    const at = lines.indexOf(hint);
    expect(lines[at - 1]).toBe("    Fixed in 1.2: CVE-liba");
    expect(lines[at + 1]).toStartWith("  libb ");
    expect(lines.filter((line) => line.startsWith("    Upgrade"))).toHaveLength(
      1,
    );
  });

  describe("with a comparison per platform", () => {
    const perPlatform: Change = (s) => {
      const guidance = s.bundledUpgradeGuidance;
      const [candidate] = guidance?.candidates ?? [];
      const [first] = s.bundledAdvisoryGroups ?? [];
      if (!guidance || !candidate || !first) throw new Error("Not a fixture");
      const wheel = (platform: string, profile: string) => ({
        ...first,
        component: "liba",
        platform,
        advisoryCount: 2,
        componentAdvisories: ["CVE-2030-1", "CVE-2030-2"].map((advisoryId) => ({
          advisoryId,
          severityScore: 6,
          severityBand: "MEDIUM",
        })),
        replacementCheck: {
          verifiedVersions: [],
          verifiedProfiles: [],
          unverifiedProfiles: [profile],
          message: "Consult the candidate checks for that profile.",
        },
      });
      const result = {
        component: "liba",
        installedVersions: ["1"],
        candidateVersions: ["9"],
        clearedAdvisoryCount: 2,
        remainingAdvisoryIds: [],
        unresolvedAdvisoryIds: [],
        introducedAdvisoryIds: ["CVE-2030-3"],
        unresolvedCandidateAdvisoryIds: [],
      };
      const profile = {
        status: "PARTIAL",
        requiredGlibcVersion: null,
        requiredMuslVersion: null,
        coverageGaps: [],
        components: [result],
      };
      s.componentCoverage = [];
      s.bundledAdvisoryGroups = [
        wheel(X86, "linux-x64"),
        wheel(MUSL, "linuxmusl-x64"),
      ];
      guidance.upstreamReleases = [];
      guidance.coverageGaps = [];
      guidance.candidates = [
        {
          ...candidate,
          version: "2",
          status: "PARTIAL",
          components: [result],
          profiles: [
            { ...profile, profile: "linux-x64" },
            {
              ...profile,
              profile: "linuxmusl-x64",
              status: "UNVERIFIED",
              requiredMuslVersion: "1.3",
              components: [],
              reason: {
                code: "fixture",
                summary: "The musl inventory is incomplete.",
                nextStep: "Check the release.",
                retryAt: null,
              },
              coverageGaps: [
                {
                  reason: "fixture",
                  message: "The musl build is unknown.",
                  nextStep: "Check the build.",
                  advisoryId: null,
                  component: null,
                },
              ],
            },
          ],
        },
      ] as never;
    };
    const opening = `${X86}: Upgrade to 2 (liba 9) fixes both bundled advisories and adds 1. ${MUSL}: 2 (requires musl 1.3+) could not be compared: The musl inventory is incomplete. Check the release.`;

    it.each([single, batch])(
      "opens with each platform's result (%p)",
      async (render) => {
        for (const surface of ["cli", "mcp"] as const) {
          const text = await render(
            "psycopg2-binary@2.9.10",
            surface,
            [],
            perPlatform,
          );
          expect(text).toContain(opening);
          expect(text).not.toContain("Consult the candidate checks");
        }
      },
    );

    // The backend copies one archive-wide message onto each component's group.
    const withMessages =
      (compared: boolean, messages: string[]): Change =>
      (s) => {
        perPlatform(s);
        const [group] = s.bundledAdvisoryGroups ?? [];
        const [candidate] = s.bundledUpgradeGuidance?.candidates ?? [];
        if (!group || !candidate) throw new Error("Not a fixture");
        const [x86] = candidate.profiles ?? [];
        candidate.profiles = compared && x86 ? [x86] : [];
        s.bundledAdvisoryGroups = [
          group,
          ...messages.map((message, index) => ({
            ...group,
            component: `lib${index}`,
            platform: ARM,
            replacementCheck: {
              verifiedVersions: [],
              verifiedProfiles: [],
              unverifiedProfiles: ["linux-arm64"],
              message,
            },
          })),
        ];
      };
    it.each([
      ["with a comparison", single, true],
      ["with a comparison", batch, true],
      ["without one", single, false],
      ["without one", batch, false],
    ] as const)(
      "states each platform message once %s (%p)",
      async (_, render, compared) => {
        const times = async (messages: string[], message: string) =>
          (
            await render(
              "psycopg2-binary@2.9.10",
              "cli",
              [],
              withMessages(compared, messages),
            )
          ).split(message).length - 1;
        const [one, other] = ["No check for arm yet.", "The arm wheel is new."];
        expect(await times([one, one, one], one)).toBe(1);
        expect(await times([one, other, one], one)).toBe(1);
        expect(await times([one, other, one], other)).toBe(1);
      },
    );

    /** A target of a verbose batch, under the name `verboseSingle` has. */
    const verboseBatch = async (change: Change): Promise<string> =>
      (
        await batch("psycopg2-binary@2.9.10", "cli", [], change, true)
      ).replaceAll("psycopg2-binary", "lxml");
    /** The report as the single verbose renderer has it, ready to change. */
    const verboseSingle = (change: Change): string => {
      const value = structuredClone(
        captures["lxml libxslt evidence"],
      ) as unknown as VulnerabilityReport;
      if (!value.security) throw new Error("Not a fixture");
      value.security.bundledUpgradeGuidance = {
        status: "NO_VERIFIED_REPLACEMENT",
        candidates: [
          {
            version: "2",
            status: "PARTIAL",
            requiredGlibcVersion: null,
            packageCheck: "NON_AFFECTING",
            components: [],
          },
        ],
        upstreamReleases: [],
        coverageGaps: [],
      };
      change(value.security);
      return flat(
        formatPackageVulnerabilitiesTerminal(value, {
          verbose: true,
          terminalWidth: 200,
        }),
      );
    };

    it("gives a verbose report a line per platform and the checks behind it", () => {
      const text = verboseSingle(perPlatform);
      for (const part of [
        opening,
        `Upgrade (${X86}): lxml 2 bundles liba 9, fixes 2 of 2 (1 new advisory)`,
        `Upgrade (${MUSL}): lxml 2 unverified, requires musl 1.3+`,
        // The reason stands above the platform's checks.
        `Upgrade to lxml 2 1 new advisory (${X86}) IDs: CVE-2030-3 Undecided (${MUSL}): The musl inventory is incomplete. Check the release. ${MUSL}: The musl build is unknown. Check the build.`,
      ])
        expect(text).toContain(part);
    });

    /**
     * Two libraries, liba with CVE-1 and CVE-2 and libb with CVE-4. The
     * upgrade clears each one's own, but its libb has CVE-1 and may have
     * CVE-2, so only libb is fixed. One undecided advisory has its own check.
     */
    const crossing: Change = (s) => {
      perPlatform(s);
      const [x86] = s.bundledAdvisoryGroups ?? [];
      const [candidate] = s.bundledUpgradeGuidance?.candidates ?? [];
      const [profile] = candidate?.profiles ?? [];
      const [liba] = profile?.components ?? [];
      if (!x86 || !candidate || !profile || !liba)
        throw new Error("Not a fixture");
      const [advisory] = x86.componentAdvisories;
      s.bundledAdvisoryGroups = [
        x86,
        {
          ...x86,
          component: "libb",
          advisoryCount: 1,
          componentAdvisories: [{ ...advisory!, advisoryId: "CVE-2030-4" }],
        },
      ];
      candidate.profiles = [
        {
          ...profile,
          components: [
            { ...liba, fixesComponent: true, introducedAdvisoryIds: [] },
            {
              ...liba,
              component: "libb",
              clearedAdvisoryCount: 1,
              introducedAdvisoryIds: ["CVE-2030-1"],
              unresolvedCandidateAdvisoryIds: ["CVE-2030-2"],
            },
          ],
          componentCoverage: [
            {
              component: "libb",
              componentVersion: "9",
              platform: X86,
              unresolvedAdvisoryCount: 1,
              continuingAdvisoryCount: 0,
              reasons: [
                {
                  summary: "The range is unclear.",
                  nextStep: "Check the releases.",
                  progress: "STOPPED",
                  advisoryCount: 1,
                  advisoryIds: ["CVE-2030-2"],
                },
              ],
            },
          ],
          coverageGaps: [
            {
              reason: "fixture",
              message: "The range of CVE-2030-2 has no end.",
              nextStep: "Ask the publisher.",
              advisoryId: "CVE-2030-2",
              component: "libb",
            },
          ],
        },
      ];
    };

    it("counts in verbose rows what the opening counts", async () => {
      const both = [verboseSingle(crossing), await verboseBatch(crossing)];
      for (const text of both)
        expect(text).toContain(
          "Upgrade to 2 fixes 1 of 3 bundled advisories (outcome unknown for 1 of the 3).",
        );
      const [report, target] = both;
      expect(report).toContain(
        "Upgrade: lxml 2 bundles liba 9, fixes 0 of 2 (outcome unknown for 1 of the 2)",
      );
      expect(report).toContain("Upgrade: lxml 2 bundles libb 9, fixes 1 of 1");
      expect(target).toContain("| fixes 1 of 2 components: libb");
    });

    it("lists the same checks in a verbose report and a batch", async () => {
      const block = (text: string) =>
        /Upgrade to lxml 2 .*Ask the publisher\./.exec(
          text.slice(text.indexOf("Affected bundled components")),
        )?.[0];
      const report = block(verboseSingle(crossing));
      expect(report).toContain(
        "libb 9: 1 advisory Check the releases. 1: The range is unclear. IDs: CVE-2030-2 Also: The range of CVE-2030-2 has no end. Ask the publisher.",
      );
      expect(block(await verboseBatch(crossing))).toBe(report!);
    });

    it("lists a check of two upgrades once in both", async () => {
      const twoUpgrades: Change = (s) => {
        perPlatform(s);
        const { candidates = [] } = s.bundledUpgradeGuidance ?? {};
        const [candidate] = candidates;
        if (!candidate) throw new Error("Not a fixture");
        candidates.push({ ...candidate, version: "1.9" });
      };
      for (const text of [
        verboseSingle(twoUpgrades),
        await verboseBatch(twoUpgrades),
      ]) {
        expect(text).toContain(
          `Upgrades to lxml 2, 1.9 ${MUSL}: The musl build is unknown. Check the build.`,
        );
        expect(
          text.split("The musl build is unknown. Check the build."),
        ).toHaveLength(2);
      }
    });

    it("counts a library's fix from its joined rows in verbose text too", async () => {
      const twoVersions: Change = (s) => {
        perPlatform(s);
        const [profile] =
          s.bundledUpgradeGuidance?.candidates[0]?.profiles ?? [];
        const [row] = profile?.components ?? [];
        if (!profile || !row) throw new Error("Not a fixture");
        profile.components = ["1", "1.1"].map((version) => ({
          ...row,
          fixesComponent: true,
          installedVersions: [version],
          clearedAdvisoryCount: 1,
        }));
      };
      for (const text of [
        verboseSingle(twoVersions),
        await verboseBatch(twoVersions),
      ]) {
        expect(text).toContain(
          `${X86}: No upgrade fixes the bundled advisories: 2 adds 1 (outcome unknown for all 2).`,
        );
        expect(text).not.toMatch(/fixes [12] of/);
      }
    });

    it("gives verbose batches a row and checks per platform", async () => {
      const text = await batch(
        "psycopg2-binary@2.9.10",
        "cli",
        [],
        perPlatform,
        true,
      );
      for (const part of [
        opening,
        `Upgrade (${X86}): psycopg2-binary 2 (liba 9) fixes 2 of 2 (1 new)`,
        `Upgrade (${MUSL}): psycopg2-binary 2 unverified, requires musl 1.3+`,
        `Upgrade to psycopg2-binary 2 1 new advisory (${X86}) IDs: CVE-2030-3 Undecided (${MUSL}): The musl inventory is incomplete. Check the release. ${MUSL}: The musl build is unknown. Check the build.`,
      ])
        expect(text).toContain(part);
    });
  });

  it("prints a report without a comparison per platform as recorded", async () => {
    const value = structuredClone(
      captures["lxml libxslt evidence"],
    ) as unknown as VulnerabilityReport;
    const advisory =
      value.security?.bundledAdvisoryGroups?.[0]?.componentAdvisories[0];
    if (!advisory) throw new Error("Not a fixture");
    // Only component reasons continue under a hanging indent.
    Object.assign(advisory, {
      summary:
        "Also: a crafted stylesheet makes the parser read past its buffer",
    });
    // A check that shares only part of its message with its row prints it whole.
    const [row] = value.security?.componentCoverage ?? [];
    const [reason] = row?.reasons ?? [];
    if (!row || !reason) throw new Error("Not a fixture");
    reason.summary = "Fixed in 1.3. Contact Prof. Brown about the build.";
    value.security!.coverageGaps = [
      {
        check: "shipped_components",
        reason: "fixture",
        message: "Fixed in 1.3. Contact Prof. Adams about the fix.",
        nextStep: reason.nextStep,
        progress: reason.progress,
        advisoryId: reason.advisoryIds[0],
        component: row.component,
        componentVersion: row.componentVersion,
        platform: row.platform,
      },
    ];
    expect(
      formatPackageVulnerabilitiesTerminal(value, {
        verbose: true,
        terminalWidth: 40,
      }),
    ).toBe(
      await Bun.file(
        `${import.meta.dir}/fixtures/no-profiles-verbose-40.txt`,
      ).text(),
    );
  });

  it("verbose folds identical wheels and keeps each one's artifact and files", () => {
    const value = structuredClone(
      captures["lxml libxslt evidence"],
    ) as unknown as VulnerabilityReport;
    const render = () =>
      formatPackageVulnerabilitiesTerminal(value, {
        verbose: true,
        terminalWidth: 200,
      });
    const text = render();
    const heads = text
      .split("\n")
      .filter((line) => /^ {2}libxslt .*\|/.test(line))
      .map((line) => line.split(" | ").slice(0, 2).join(" | "));
    expect(heads).toEqual([
      `  libxslt 1.1.43 (${ARM}, ${MUSL}) | 3 advisories: 1 high, 1 medium, 1 low (highest 7.5), 1 matching file`,
      `  libxslt 1.1.43 (${X86}) | 1 advisory: 1 medium (highest 5.5), 1 matching file`,
    ]);
    const joined = flat(text);
    for (const group of value.security?.bundledAdvisoryGroups ?? [])
      expect(joined.split(group.artifactPath!)).toHaveLength(2);
    expect(joined).toContain(`Artifact (${ARM}): /packages/bb/97/`);
    expect(joined).toContain(`Artifact (${MUSL}): /packages/0c/97/`);
    expect(joined).toContain(
      `File: lxml/etree.cpython-311-aarch64-linux-gnu.so (${ARM}) File: lxml/etree.cpython-311-x86_64-linux-musl.so (${MUSL})`,
    );
    // Each group says so for its own files, so no section repeats it.
    expect(joined).not.toContain("Vendor patches not checked for libxslt");
    expect(joined).not.toContain("Bundled components without undecided");
    // Another basis is another result.
    value.security!.bundledAdvisoryGroups![0]!.matchBasis = "LINKED_CODE";
    expect(render()).toContain(`  libxslt 1.1.43 (${ARM}) | 3 advisories`);
  });
});

describe("platform rule", () => {
  const entry = (platform: string, ids: string) => ({
    component: "liba",
    componentVersion: "1",
    platform,
    ids,
  });

  it("merges platforms only when all entries of each agree", () => {
    const rows = mergePlatforms(
      [entry("a", "1"), entry("b", "1"), entry("a", "2"), entry("c", "1")],
      (scope) => scope.map(({ ids }) => ids),
    );
    expect(rows.map((row) => row.map((e) => e.platform + e.ids))).toEqual([
      ["a1", "a2"],
      ["b1", "c1"],
    ]);
  });

  it("names platforms only when a checked one is missing", () => {
    const row = [entry("a", "1"), entry("b", "1")];
    expect(platformNames(row, new Set(["a", "b"]))).toBe("");
    expect(platformNames(row, new Set(["a", "b", "c"]))).toBe("a, b");
  });
});

describe("upgrade scope", () => {
  const group = (
    platform: string,
    check?: Partial<NonNullable<BundledAdvisoryGroup["replacementCheck"]>>,
    component = "liba",
  ) => ({
    component,
    platform,
    ids: ["A", "B"],
    ...(check && {
      replacementCheck: {
        verifiedVersions: [],
        verifiedProfiles: [],
        unverifiedProfiles: [],
        message: null,
        ...check,
      },
    }),
  });
  const musl = group("musl", {
    unverifiedProfiles: ["linuxmusl-x64"],
    message: "Musl not checked.",
  });
  const candidate = {
    version: "2",
    status: "PARTIAL",
    requiredGlibcVersion: null,
    packageCheck: "NON_AFFECTING",
    components: [
      {
        component: "liba",
        candidateVersions: [],
        clearedAdvisoryCount: 2,
        remainingAdvisoryIds: [],
        unresolvedAdvisoryIds: [],
        introducedAdvisoryIds: [],
        unresolvedCandidateAdvisoryIds: [],
      },
    ],
  };
  type Groups = ReturnType<typeof group>[];
  const outcome = (groups: Groups, guidance?: object) =>
    scopedUpgradeOutcome(
      "pkg",
      groups,
      ({ ids }) => ids,
      guidance as never,
      false,
    );
  const offered = {
    status: "NO_VERIFIED_REPLACEMENT",
    candidates: [candidate],
  };

  it("keeps one wheel's proof the release as a whole lacks", () => {
    const glibc = group("glibc", {
      verifiedVersions: ["2"],
      verifiedProfiles: ["linux-x64"],
    });
    expect(outcome([glibc, musl], offered)).toMatchObject({
      sentence:
        "glibc: Upgrade to 2 fixes both bundled advisories (verified). Musl not checked.",
      // The report as a whole has no verified upgrade.
      verified: false,
    });
    expect(outcome([glibc], offered)).toMatchObject({
      sentence: "Upgrade to 2 fixes both bundled advisories (verified).",
      verified: true,
    });
  });

  it("reports the comparison unscoped where no group names its profiles", () => {
    expect(outcome([group("a"), group("b")], offered)?.sentence).toBe(
      "Upgrade to 2 fixes both bundled advisories (other checks failed or incomplete).",
    );
  });

  it("gives the backend's reason where nothing was compared", () => {
    expect(outcome([musl])?.sentence).toBe("Musl not checked.");
    expect(outcome([musl], offered)?.sentence).toBe("Musl not checked.");
    expect(outcome([group("a")])).toBeUndefined();
    // No newer release holds for every platform.
    expect(
      outcome([musl], { status: "NO_NEWER_STABLE_RELEASE", candidates: [] })
        ?.sentence,
    ).toBe("No upgrade is available: there is no newer stable pkg release.");
  });

  it("names the compared platform of one universal file, and which have no proof", () => {
    const any = group("any", {
      verifiedVersions: ["2"],
      verifiedProfiles: ["linux-x64"],
      unverifiedProfiles: ["linux-arm64"],
      message: "Arm not checked.",
    });
    expect(outcome([any], offered)).toMatchObject({
      sentence:
        "Linux x64: Upgrade to 2 fixes both bundled advisories (verified). Arm not checked.",
      verified: false,
      scoped: true,
    });
    // Nothing is open once its only profile is verified.
    any.replacementCheck!.unverifiedProfiles = [];
    any.replacementCheck!.message = null;
    expect(outcome([any], offered)).toMatchObject({
      sentence: "Upgrade to 2 fixes both bundled advisories (verified).",
      verified: true,
    });
  });
});

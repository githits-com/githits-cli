import { describe, expect, it } from "bun:test";
import {
  type BundledAdvisoryGroup,
  countVulnerabilityCoverageGaps,
  type DistributionOrigin,
  type VulnerabilityComponentCoverage,
  type VulnerabilityCoverageGap,
  type VulnerabilityEvidence,
  type VulnerabilityReport,
} from "@githits/core-internal";
import { createMockPackageIntelligenceService } from "../services/test-helpers.js";
import {
  compactOriginLabels,
  detailOriginLines,
  distributionAssessed,
  gapOriginLines,
  originLabel,
  scopedOriginLabels,
} from "./distribution-origin.js";
import captures from "./fixtures/distribution-origins.json";
import {
  prepareVulnerabilityBatch,
  renderVulnerabilityBatch,
} from "./package-vulnerabilities-batch.js";
import {
  buildPackageVulnerabilitiesSuccessPayload,
  formatPackageVulnerabilitiesTerminal,
} from "./package-vulnerabilities-response.js";

/** Real backend dev records, trimmed to the fields these tests read. */
type Capture = {
  bundledAdvisoryGroups: (Omit<BundledAdvisoryGroup, "componentAdvisories"> & {
    advisoryIds: string[];
    distributionOrigins: DistributionOrigin[];
  })[];
  componentCoverage: (VulnerabilityComponentCoverage & {
    distributionOrigins: DistributionOrigin[];
  })[];
  coverageGaps?: Record<string, unknown>[];
  counts?: Record<
    | "affectedVulnerabilityCount"
    | "nonAffectingVulnerabilityCount"
    | "unknownVulnerabilityCount",
    number
  >;
};
const real = captures as unknown as Record<string, Capture> & {
  receipts: Record<string, Record<string, VulnerabilityEvidence>>;
};

const KERBEROS_UNDECIDED = [
  "CVE-2026-155441",
  "CVE-2017-11462",
  "CVE-2017-15088",
  "CVE-2024-37371",
  "CVE-2018-5709",
  "CVE-2020-28196",
  "CVE-2021-36222",
  "CVE-2024-26461",
  "CVE-2024-37370",
  "CVE-2018-5710",
  "CVE-2024-26462",
  "CVE-2024-26458",
  "CVE-2022-39028",
  "CVE-2023-36054",
];
const RECEIPTS = {
  "CVE-2016-3119": [
    "0:1.14.1-26.el7",
    "https://access.redhat.com/errata/RHSA-2016:2591",
    "https://lists.centos.org/pipermail/centos-cr-announce/2016-November/029541.html",
  ],
  "CVE-2017-11368": [
    "0:1.15.1-18.el7",
    "https://access.redhat.com/errata/RHSA-2018:0666",
    "https://lists.centos.org/pipermail/centos-cr-announce/2018-April/031153.html",
  ],
  "CVE-2018-20217": [
    "0:1.15.1-37.el7_7.2",
    "https://access.redhat.com/errata/RHBA-2019:2599",
    "https://lists.centos.org/pipermail/centos-announce/2019-September/085582.html",
  ],
  "CVE-2018-5729": [
    "0:1.15.1-34.el7",
    "https://access.redhat.com/errata/RHSA-2018:3071",
    "https://lists.centos.org/pipermail/centos-cr-announce/2018-November/031757.html",
  ],
  "CVE-2018-5730": [
    "0:1.15.1-34.el7",
    "https://access.redhat.com/errata/RHSA-2018:3071",
    "https://lists.centos.org/pipermail/centos-cr-announce/2018-November/031757.html",
  ],
  "CVE-2021-37750": [
    "0:1.15.1-51.el7_9",
    "https://access.redhat.com/errata/RHSA-2021:4788",
    "https://lists.centos.org/pipermail/centos-announce/2021-December/086213.html",
  ],
} as const;

/** The client omits null fields and empty origin lists when it decodes. */
function decoded<T>(record: object): T {
  return Object.fromEntries(
    Object.entries(record).filter(
      ([key, value]) =>
        value !== null &&
        !(
          key === "distributionOrigins" &&
          Array.isArray(value) &&
          !value.length
        ),
    ),
  ) as T;
}

function report(name: string, scope?: "non_affecting"): VulnerabilityReport {
  const capture = real[name];
  if (!capture) throw new Error(`Missing capture ${name}`);
  const [pkg, version] = name.split(" ")[0]!.split("@");
  const groups: BundledAdvisoryGroup[] = scope
    ? []
    : (capture.bundledAdvisoryGroups ?? []).map((group) => {
        const { advisoryIds, ...rest } =
          decoded<Capture["bundledAdvisoryGroups"][number]>(group);
        return {
          ...rest,
          componentAdvisories: advisoryIds.map((advisoryId) => ({
            advisoryId,
            severityScore: 5,
            severityBand: "MEDIUM",
          })),
        };
      });
  return {
    package: { registry: "PYPI", name: pkg!, version: version! },
    security: {
      assessmentComplete: false,
      assessmentReasons: ["SHIPPED_COMPONENTS_INCOMPLETE"],
      assessmentStatus: "AFFECTED",
      affectedVulnerabilityCount: 0,
      nonAffectingVulnerabilityCount: 0,
      unknownVulnerabilityCount: 0,
      ...capture.counts,
      allVulnerabilityCount: Object.values(capture.counts ?? {}).reduce(
        (sum, n) => sum + n,
        0,
      ),
      currentVersionAffected: true,
      vulnerabilities: [],
      bundledAdvisoryGroups: groups,
      componentCoverage: (capture.componentCoverage ?? []).map((row) =>
        decoded<VulnerabilityComponentCoverage>(row),
      ),
      coverageGaps: (capture.coverageGaps ?? []).map((gap) =>
        decoded<VulnerabilityCoverageGap>(gap),
      ),
    },
  };
}

function render(
  value: VulnerabilityReport,
  options: { surface?: "cli" | "mcp"; verbose?: boolean; scope?: string } = {},
): string {
  return formatPackageVulnerabilitiesTerminal(value, {
    terminalWidth: 100,
    surface: options.surface ?? "cli",
    verbose: options.verbose ?? false,
    filter: options.scope
      ? ({ advisoryScope: options.scope } as never)
      : undefined,
  });
}

function count(text: string, part: string): number {
  return text.split(part).length - 1;
}

const VERIFIED_KERBEROS =
  "Verified distribution build: centos:7 krb5-libs 0:1.15.1-55.el7_9 (x86_64)";
const DECLARED_KERBEROS =
  "The SBOM declares a member from centos package krb5-libs 1.15.1-55.el7_9. GitHits has not checked whether that package includes the fix.";

function origin(overrides: Partial<DistributionOrigin>): DistributionOrigin {
  return {
    evidenceKind: "VERIFIED_BUILD",
    distribution: "centos",
    packageName: "krb5-libs",
    release: "0:1.15.1-55.el7_9",
    stream: "centos:7",
    architecture: "x86_64",
    memberPaths: ["pkg.libs/libkrb5.so.3"],
    ...overrides,
  };
}

describe("distribution origin labels", () => {
  it("names a verified build's stream, package, verbatim release and architecture", () => {
    expect(originLabel(origin({}))).toBe(VERIFIED_KERBEROS);
  });

  it("states a declaration as one, with the declared release verbatim", () => {
    expect(
      originLabel(
        origin({
          evidenceKind: "DECLARED_SBOM",
          release: "1.15.1-55.el7_9",
          stream: null,
          architecture: null,
        }),
      ),
    ).toBe(DECLARED_KERBEROS);
  });

  it("names an origin kind it does not know without claiming a check", () => {
    expect(originLabel(origin({ evidenceKind: "SIGNED_MANIFEST" }))).toBe(
      "Distribution origin (signed manifest): centos:7 krb5-libs 0:1.15.1-55.el7_9 (x86_64)",
    );
  });

  it("shows a verified subject once and leaves a declaration about the same member to details", () => {
    const declared = origin({
      evidenceKind: "DECLARED_SBOM",
      release: "1.15.1-55.el7_9",
      stream: null,
      architecture: null,
    });
    expect(compactOriginLabels([origin({}), declared])).toEqual([
      VERIFIED_KERBEROS,
    ]);
    // A declaration about another member is not covered by the build.
    expect(
      compactOriginLabels([
        origin({}),
        { ...declared, memberPaths: ["pkg.libs/libgssapi.so.2"] },
      ]),
    ).toEqual([VERIFIED_KERBEROS, DECLARED_KERBEROS]);
    expect(detailOriginLines([origin({}), declared], "")).toEqual([
      VERIFIED_KERBEROS,
      "  File: pkg.libs/libkrb5.so.3",
      DECLARED_KERBEROS,
      "  File: pkg.libs/libkrb5.so.3",
    ]);
  });

  it("collapses identical subjects and keeps distinct ones", () => {
    expect(
      compactOriginLabels([
        origin({}),
        origin({ memberPaths: ["pkg.libs/libk5crypto.so.3"] }),
        origin({ architecture: "aarch64" }),
      ]),
    ).toEqual([
      VERIFIED_KERBEROS,
      "Verified distribution build: centos:7 krb5-libs 0:1.15.1-55.el7_9 (aarch64)",
    ]);
    // Details keep each member scope.
    expect(
      detailOriginLines(
        [origin({}), origin({}), origin({ memberPaths: ["b.so"] })],
        "",
      ).filter((line) => line.includes("File:")),
    ).toEqual(["  File: pkg.libs/libkrb5.so.3", "  File: b.so"]);
  });

  it("adds only details under a gap whose message states its origin", () => {
    const declared = origin({
      evidenceKind: "DECLARED_SBOM",
      purl: "pkg:rpm/centos/krb5-libs@1.15.1-55.el7_9",
    });
    expect(gapOriginLines([declared, declared], "  ")).toEqual([
      "  File: pkg.libs/libkrb5.so.3",
      "  Package URL: pkg:rpm/centos/krb5-libs@1.15.1-55.el7_9",
    ]);
    // Several origins are told apart by subject, not by repeating the message.
    expect(
      gapOriginLines([declared, origin({ memberPaths: ["b.so"] })], ""),
    ).toEqual([
      "Origin: centos:7 krb5-libs 0:1.15.1-55.el7_9 (x86_64)",
      "  File: pkg.libs/libkrb5.so.3",
      "  Package URL: pkg:rpm/centos/krb5-libs@1.15.1-55.el7_9",
      "Origin: centos:7 krb5-libs 0:1.15.1-55.el7_9 (x86_64)",
      "  File: b.so",
    ]);
  });

  it("omits an origin's file rows only where they repeat the listed files", () => {
    const both = origin({ memberPaths: ["a.so", "b.so"] });
    expect(detailOriginLines([both], "", ["b.so", "a.so"])).toEqual([
      VERIFIED_KERBEROS,
    ]);
    expect(detailOriginLines([both], "", ["a.so"])).toEqual([
      VERIFIED_KERBEROS,
      "  File: a.so",
      "  File: b.so",
    ]);
  });

  it("names each origin's exact scope when a line spans several", () => {
    const group = (
      componentVersion: string,
      platform: string,
      origins: DistributionOrigin[] = [origin({})],
    ) => ({
      component: "MIT Kerberos",
      componentVersion,
      platform,
      distributionOrigins: origins,
    });
    const same = (p: string) => p;
    expect(scopedOriginLabels([group("1", "x86")], same)).toEqual([
      VERIFIED_KERBEROS,
    ]);
    // A shared version is not repeated; each platform keeps its line.
    expect(
      scopedOriginLabels([group("1", "x86"), group("1", "arm")], same),
    ).toEqual([`x86: ${VERIFIED_KERBEROS}`, `arm: ${VERIFIED_KERBEROS}`]);
    // Crossed: the same build on 1/x86 and 2/arm, both versions on both.
    expect(
      scopedOriginLabels(
        [
          group("1", "x86"),
          group("1", "arm", []),
          group("2", "x86", []),
          group("2", "arm"),
        ],
        same,
      ),
    ).toEqual([`1 x86: ${VERIFIED_KERBEROS}`, `2 arm: ${VERIFIED_KERBEROS}`]);
    // Identical subject and scope pairs merge.
    expect(
      scopedOriginLabels([group("1", "x86"), group("1", "x86")], same),
    ).toEqual([VERIFIED_KERBEROS]);
  });

  it("counts a group assessed only when every member has a verified build", () => {
    const paths = ["a.so", "b.so"];
    expect(
      distributionAssessed({
        memberPaths: paths,
        distributionOrigins: [origin({ memberPaths: ["a.so"] })],
      }),
    ).toBe(false);
    expect(
      distributionAssessed({
        memberPaths: paths,
        distributionOrigins: [
          origin({ memberPaths: ["a.so"] }),
          origin({ memberPaths: ["b.so"], evidenceKind: "verified_build" }),
        ],
      }),
    ).toBe(true);
    expect(
      distributionAssessed({
        memberPaths: paths,
        distributionOrigins: [
          origin({ memberPaths: paths, evidenceKind: "DECLARED_SBOM" }),
        ],
      }),
    ).toBe(false);
  });
});

describe("bundled origins in package vulnerability text (real dev records)", () => {
  it.each(["cli", "mcp"] as const)(
    "%s: psycopg2-binary names the verified build once with the affected Kerberos group",
    (surface) => {
      const text = render(report("psycopg2-binary@2.9.13"), { surface });
      const flat = text.replace(/\s+/g, " ");
      expect(count(flat, VERIFIED_KERBEROS)).toBe(1);
      expect(flat).not.toContain("The SBOM declares");
      expect(flat).toContain(
        `MIT Kerberos 1.15.1: 12 advisories, 12 medium (highest 5) ${VERIFIED_KERBEROS} Top:`,
      );
      // The unresolved row keeps the backend's distribution reason and IDs.
      expect(flat).toContain("MIT Kerberos 1.15.1: 14 advisories");
      expect(flat).toContain(
        "14: Verified build centos:7 krb5-libs 0:1.15.1-55.el7_9: Advisory applicability remains unresolved because GitHits has no stored distribution fix record for the listed IDs.",
      );
      for (const id of KERBEROS_UNDECIDED) expect(flat).toContain(id);
      // Distribution-fixed advisories are neither affected nor undecided.
      for (const id of Object.keys(RECEIPTS)) expect(flat).not.toContain(id);
      expect(flat).toContain(
        `Vendor patches not checked for OpenSSL. Use ${surface === "mcp" ? "verbose=true" : "--verbose"}`,
      );
    },
  );

  it("names the verified build on psycopg-binary without a declaration", () => {
    const flat = render(report("psycopg-binary@3.2.1")).replace(/\s+/g, " ");
    expect(count(flat, VERIFIED_KERBEROS)).toBe(1);
    expect(flat).not.toContain("SBOM");
    expect(flat).toContain("Vendor patches not checked for OpenSSL.");
  });

  it("keeps pysqlite3-binary's two SQLite members separate", () => {
    const text = render(report("pysqlite3-binary@0.5.4.post2"));
    const flat = text.replace(/\s+/g, " ");
    const verified =
      "Verified distribution build: centos:7 sqlite 0:3.7.17-8.el7_7.1 (x86_64)";
    expect(count(flat, verified)).toBe(1);
    const lines = text.split("\n");
    const at = lines.findIndex((line) => line.includes(verified));
    expect(lines[at - 1]).toContain("SQLite 3.7.17: 48 advisories");
    expect(flat).toContain("SQLite 3.51.1: 25 advisories");
    expect(flat).toContain("Vendor patches not checked for SQLite 3.51.1.");
  });

  it("shows origins on the component row when no affected group is shown", () => {
    const text = render(report("psycopg2-binary@2.9.13", "non_affecting"), {
      scope: "non_affecting",
    });
    const lines = text.split("\n");
    const at = lines.findIndex((line) =>
      line.includes("Verified distribution"),
    );
    expect(lines[at - 1]).toBe("  MIT Kerberos 1.15.1: 14 advisories");
    expect(lines[at]).toBe(`    ${VERIFIED_KERBEROS}`);
    expect(text).not.toContain("The SBOM declares");
  });

  it("shows a declaration-only origin once across the affected group and its row", () => {
    const value = report("psycopg2-binary@2.9.13");
    const security = value.security!;
    for (const entry of [
      ...(security.bundledAdvisoryGroups ?? []),
      ...(security.componentCoverage ?? []),
    ])
      entry.distributionOrigins = entry.distributionOrigins?.filter(
        (o) => o.evidenceKind === "DECLARED_SBOM",
      );
    const flat = render(value).replace(/\s+/g, " ");
    expect(count(flat, DECLARED_KERBEROS)).toBe(1);
    // A declaration is not an assessment: the caveat still covers Kerberos.
    expect(flat).toContain("Vendor patches not checked. Use --verbose");
    // Without the affected group the row carries it.
    const rowOnly = render(report("psycopg2-binary@2.9.13", "non_affecting"), {
      scope: "non_affecting",
    });
    expect(count(rowOnly.replace(/\s+/g, " "), VERIFIED_KERBEROS)).toBe(1);
  });

  it("does not double the declaration a standalone gap message already states", () => {
    const value = report("psycopg2-binary@2.9.13 unmatched");
    value.security!.bundledAdvisoryGroups = [];
    value.security!.componentCoverage = [];
    for (const verbose of [false, true]) {
      const flat = render(value, { verbose }).replace(/\s+/g, " ");
      expect(count(flat, "SBOM declares a member")).toBe(1);
      expect(flat).toContain(
        "MIT Kerberos 1.15.1 — No imported advisory gives a usable comparison for this bundled library. The wheel SBOM declares a member from centos package krb5-libs 1.15.1-55.el7_9.",
      );
      expect(flat).not.toMatch(/\d+ advisories? \(/);
    }
    // Verbose details name the declared member.
    expect(render(value, { verbose: true })).toContain(
      "  File: psycopg2_binary.libs/libkrb5-fcafa220.so.3.3",
    );
  });

  it.each([false, true])(
    "keeps origins in JSON (compact: %p), omitting empty lists",
    (compactJson) => {
      const value = report("psycopg2-binary@2.9.13");
      for (const group of value.security!.bundledAdvisoryGroups ?? []) {
        group.componentSeveritySummary = {
          highestScore: 5,
          critical: 0,
          high: 0,
          medium: group.advisoryCount,
          low: 0,
          unscored: 0,
        };
        for (const advisory of group.componentAdvisories)
          advisory.severityType = "CVSS_V3";
      }
      // The standalone (unmatched wheel) declaration reaches compact JSON
      // through the gap counts.
      const unmatched = real["psycopg2-binary@2.9.13 unmatched"]!;
      const standalone = unmatched.coverageGaps!.map((gap) =>
        decoded<VulnerabilityCoverageGap>(gap),
      );
      value.security!.coverageGapCounts =
        countVulnerabilityCoverageGaps(standalone);
      const json = JSON.parse(
        JSON.stringify(
          buildPackageVulnerabilitiesSuccessPayload(value, { compactJson }),
        ),
      );
      const [kerberos, openssl] = json.bundledAdvisoryGroups ?? [];
      expect(kerberos?.distributionOrigins).toHaveLength(2);
      expect(kerberos?.distributionOrigins?.[1]).toMatchObject({
        evidenceKind: "DECLARED_SBOM",
        release: "1.15.1-55.el7_9",
        declarationPath:
          "psycopg2_binary-2.9.13.dist-info/sboms/auditwheel.cdx.json",
      });
      expect(openssl).not.toHaveProperty("distributionOrigins");
      expect(json.summary.componentCoverage?.[0]?.distributionOrigins).toEqual(
        real["psycopg2-binary@2.9.13"]!.componentCoverage[0]!
          .distributionOrigins,
      );
      expect(json.summary.coverageGapCounts).toEqual([
        expect.objectContaining({
          componentOrigins: [
            {
              component: "MIT Kerberos",
              componentVersion: "1.15.1",
              platform: "manylinux_2_17_x86_64",
              distributionOrigins: [
                expect.objectContaining({
                  evidenceKind: "DECLARED_SBOM",
                  packageName: "krb5-libs",
                  memberPaths: ["psycopg2_binary.libs/libkrb5-fcafa220.so.3.3"],
                }),
              ],
            },
          ],
        }),
      ]);
    },
  );
});

describe("verbose distribution evidence (real dev records)", () => {
  it("drops the generic vendor caveat only for groups whose members have a verified build", () => {
    const value = report("psycopg2-binary@2.9.13");
    for (const group of value.security!.bundledAdvisoryGroups ?? []) {
      group.matchBasis = "VERIFIED_NATIVE_IDENTITY";
      group.upstreamCommit = null;
      group.componentSeveritySummary = {
        highestScore: 5,
        critical: 0,
        high: 0,
        medium: group.advisoryCount,
        low: 0,
        unscored: 0,
      };
    }
    const text = render(value, { verbose: true });
    const flat = text.replace(/\s+/g, " ");
    expect(flat).toContain(
      "MIT Kerberos 1.15.1 (manylinux_2_17_x86_64) | 12 advisories: 12 medium (highest 5), 1 matching file | identified from the binary | artifact",
    );
    expect(flat).toContain(
      "OpenSSL 3.5.8 (manylinux_2_17_x86_64) | 27 advisories: 27 medium (highest 5), 1 matching file | identified from the binary, vendor patches not checked | artifact",
    );
    // The group's one file is listed once, after the origins that cover it.
    const lines = text.split("\n");
    const at = lines.indexOf(`    ${VERIFIED_KERBEROS}`);
    expect(lines.slice(at, at + 8)).toEqual([
      `    ${VERIFIED_KERBEROS}`,
      "      Source package: krb5",
      "    The SBOM declares a member from centos package krb5-libs 1.15.1-55.el7_9. GitHits has not",
      "    checked whether that package includes the fix.",
      "      Package URL: pkg:rpm/centos/krb5-libs@1.15.1-55.el7_9",
      "      Declared in: psycopg2_binary-2.9.13.dist-info/sboms/auditwheel.cdx.json",
      "      Original path: /lib64/libkrb5.so.3.3",
      "    File: psycopg2_binary.libs/libkrb5-fcafa220.so.3.3",
    ]);
  });

  function receiptReport(
    name: string,
    status: "NON_AFFECTING" | "AFFECTED" = "NON_AFFECTING",
  ): VulnerabilityReport {
    const value = report(name, "non_affecting");
    value.security!.vulnerabilities = Object.entries(
      real.receipts[name] ?? {},
    ).map(([id, receipt]) => ({
      osvId: id,
      relationship: "PACKAGE",
      assessmentStatus: status,
      assessmentComplete: true,
      affectsInspectedVersion: status === "AFFECTED",
      severityScore: 5,
      evidence: [
        decoded<VulnerabilityEvidence>({
          ...receipt,
          bundledArtifact: {
            ...receipt.bundledArtifact!,
            sha512: "unused",
            matchBasis: "VERIFIED_NATIVE_IDENTITY",
            uncertaintyFlags: [],
            replacement: null,
            members: receipt.bundledArtifact!.members.map((member) => ({
              ...member,
              symbols: [],
              upstreamCommit: null,
            })),
          },
        }),
      ],
    }));
    return value;
  }

  it.each(["cli", "mcp"] as const)(
    "%s: shows all six distribution fix receipts with release, publisher and both links",
    (surface) => {
      const text = render(receiptReport("psycopg2-binary@2.9.13"), {
        surface,
        verbose: true,
        scope: "non_affecting",
      });
      const lines = text.split("\n");
      for (const [id, [fixed, redHat, centos]] of Object.entries(RECEIPTS)) {
        const start = lines.findIndex((line) =>
          line.includes(`${id}  [non-affecting]`),
        );
        expect(start).toBeGreaterThan(-1);
        const end = lines.findIndex(
          (line, index) => index > start && line === "",
        );
        const block = lines.slice(start, end < 0 ? undefined : end);
        expect(block).toContain(
          "    Evidence: bundled component | package | " +
            id +
            " | non-affecting",
        );
        expect(block).toContain(
          `      Reason: centos:7 krb5-libs fixed in ${fixed}. Publisher: Red Hat.`,
        );
        expect(block).toContain(`      Reference: ${redHat}`);
        expect(block).toContain(`      Reference: ${centos}`);
        expect(block).toContain(
          "      File: psycopg2_binary.libs/libkrb5-fcafa220.so.3.3 (1.15.1)",
        );
        expect(block.join(" ")).toContain(
          "sha256:930e7e58b33a4f9c39e7532d7a40147925cf3372baed4229cbebe0cf3ba9ce6b",
        );
        // The receipt names the verified build; the declaration about the
        // same member stays with the component row and in JSON.
        expect(block.join(" ").replace(/\s+/g, " ")).toContain(
          `File: psycopg2_binary.libs/libkrb5-fcafa220.so.3.3 (1.15.1) ${VERIFIED_KERBEROS}`,
        );
        expect(block.join(" ")).not.toContain("SBOM");
      }
    },
  );

  it("keeps the earlier wheel's member and artifact on its own receipt", () => {
    const text = render(receiptReport("psycopg-binary@3.2.1"), {
      verbose: true,
      scope: "non_affecting",
    });
    expect(text).toContain(
      "      File: psycopg_binary.libs/libkrb5-fcafa220.so.3.3 (1.15.1)",
    );
    expect(text.replace(/\s+/g, " ")).toContain(
      "sha256:aa3931f308ab4a479d0ee22dc04bea867a6365cac0172e5ddcba359da043854b",
    );
    expect(text).not.toContain("SBOM");
  });

  it("keeps the outer assessment when an affected finding carries a distribution receipt", () => {
    const text = render(receiptReport("psycopg2-binary@2.9.13", "AFFECTED"), {
      verbose: true,
    });
    expect(text).toContain("CVE-2021-37750");
    expect(text).not.toContain("CVE-2021-37750  [non-affecting]");
    expect(text).toContain(
      "    Evidence: bundled component | package | CVE-2021-37750 | non-affecting",
    );
  });

  it("lists origin details once on receipts when no row or group lists them", () => {
    const withRow = render(receiptReport("psycopg2-binary@2.9.13"), {
      verbose: true,
      scope: "non_affecting",
    });
    // The component row lists the details; receipts only name the build.
    expect(count(withRow, "Source package: krb5")).toBe(1);
    expect(count(withRow, "Original path: /lib64/libkrb5.so.3.3")).toBe(1);
    // Receipt only: the component has neither a row nor a group.
    const value = receiptReport("psycopg2-binary@2.9.13");
    value.security!.componentCoverage = [];
    const text = render(value, { verbose: true, scope: "non_affecting" });
    expect(count(text, "Source package: krb5")).toBe(1);
    expect(count(text, "Declared in: ")).toBe(1);
    expect(count(text, "Original path: /lib64/libkrb5.so.3.3")).toBe(1);
    expect(count(text.replace(/\s+/g, " "), VERIFIED_KERBEROS)).toBe(6);
    const lines = text.split("\n");
    const first = lines.findIndex((line) => line.includes("Source package"));
    expect(lines.slice(first - 3, first + 1).join(" ")).toContain(
      "File: psycopg2_binary.libs/libkrb5-fcafa220.so.3.3 (1.15.1)",
    );
  });

  it("lists no receipt in compact text", () => {
    const text = render(receiptReport("psycopg2-binary@2.9.13"), {
      scope: "non_affecting",
    });
    expect(text).not.toContain("Publisher: Red Hat");
    expect(text).not.toContain("Reference:");
  });
});

describe("partial verification", () => {
  const gssapi = "psycopg2_binary.libs/libgssapi_krb5-497db0c6.so.2.2";
  const x86 = "manylinux_2_17_x86_64";
  const arm = "manylinux_2_17_aarch64";
  type Group = BundledAdvisoryGroup;

  /** psycopg2-binary's Kerberos group, varied, beside its OpenSSL group. */
  function withKerberos(
    vary: (kerberos: Group) => Group[],
  ): VulnerabilityReport {
    const value = report("psycopg2-binary@2.9.13");
    const security = value.security!;
    const [kerberos, openssl] = security.bundledAdvisoryGroups ?? [];
    security.bundledAdvisoryGroups = [...vary(kerberos!), openssl!].map(
      (group) => ({
        ...group,
        matchBasis: "VERIFIED_NATIVE_IDENTITY",
        upstreamCommit: null,
        componentSeveritySummary: {
          highestScore: 5,
          critical: 0,
          high: 0,
          medium: group.advisoryCount,
          low: 0,
          unscored: 0,
        },
      }),
    );
    security.componentCoverage = [];
    security.coverageGaps = [];
    return value;
  }
  const unverified = (group: Group, overrides: Partial<Group>): Group => ({
    ...group,
    distributionOrigins: undefined,
    memberPaths: [
      `psycopg2_binary.libs/libkrb5-${overrides.platform ?? group.platform}-${overrides.componentVersion ?? group.componentVersion}.so`,
    ],
    ...overrides,
  });
  const cases = {
    member: (k: Group) => [
      { ...k, memberPaths: [...(k.memberPaths ?? []), gssapi] },
    ],
    platform: (k: Group) => [k, unverified(k, { platform: arm })],
    // The same build on 1.15.1 x86 and 1.16.0 arm; both versions ship on
    // both platforms.
    crossed: (k: Group) => [
      k,
      unverified(k, { platform: arm }),
      unverified(k, { componentVersion: "1.16.0" }),
      {
        ...k,
        componentVersion: "1.16.0",
        platform: arm,
        artifactPath: "/arm.whl",
      },
    ],
    // A verified artifact group beside an unverified one on the same
    // version and platform.
    artifacts: (k: Group) => [k, unverified(k, { artifactPath: "/other.whl" })],
    // Wheels for two Python versions on one platform ship the same member
    // path; only the first wheel's copy has a verified build.
    wheels: (k: Group) => [
      k,
      {
        ...k,
        artifactPath: "/cp312.whl",
        artifactDigest: "sha256:cp312",
        distributionOrigins: k.distributionOrigins?.filter(
          (o) => o.evidenceKind === "DECLARED_SBOM",
        ),
      },
    ],
  };

  async function batch(
    value: VulnerabilityReport,
    surface: "cli" | "mcp",
  ): Promise<string> {
    const groups = value.security!.bundledAdvisoryGroups ?? [];
    const service = createMockPackageIntelligenceService({
      packageVulnerabilitiesBatch: async () =>
        [
          {
            assessment: {
              version: "2.9.13",
              assessmentStatus: "affected",
              assessmentComplete: false,
              assessmentReasons: [],
              coverageGaps: [],
              affectedVulnerabilityCount: 39,
              unknownVulnerabilityCount: 0,
              nonAffectingDisagreementCount: 0,
              upgradePaths: [],
              findings: [],
              bundledUpgradeGuidance: null,
              bundledAdvisoryGroups: groups.map((group) => ({
                component: group.component,
                componentVersion: group.componentVersion,
                platform: group.platform,
                uncertaintyFlags: group.uncertaintyFlags,
                advisoryIds: group.componentAdvisories.map((a) => a.advisoryId),
                memberPaths: group.memberPaths,
                artifactDigest: group.artifactDigest,
                componentSeveritySummary: { highestScore: 5 },
                ...(group.distributionOrigins && {
                  distributionOrigins: group.distributionOrigins.map((o) => ({
                    ...o,
                    evidenceKind: o.evidenceKind.toLowerCase(),
                  })),
                }),
              })),
            },
          },
        ] as never,
    });
    const { output } = await renderVulnerabilityBatch(
      service,
      prepareVulnerabilityBatch(["pypi:psycopg2-binary@2.9.13"], {}),
      { surface, width: 100 },
    );
    return output.replace(/\s+/g, " ");
  }
  const flat = (text: string) => text.replace(/\s+/g, " ");

  for (const surface of ["cli", "mcp"] as const) {
    it(`${surface}: scopes the caveat to the members without a verified build`, async () => {
      const value = withKerberos(cases.member);
      expect(flat(render(value, { surface }))).toContain(
        "Vendor patches not checked for MIT Kerberos 1.15.1 (1 of 2 files), OpenSSL.",
      );
      const verbose = flat(render(value, { surface, verbose: true }));
      expect(verbose).toContain(
        `2 matching files | identified from the binary, vendor patches not checked for ${gssapi} | artifact`,
      );
      // The build covers one of the two files, so it names that file.
      expect(verbose).toContain(
        `${VERIFIED_KERBEROS} File: psycopg2_binary.libs/libkrb5-fcafa220.so.3.3 Source package: krb5`,
      );
      expect(await batch(value, surface)).toContain(
        `MIT Kerberos 1.15.1: 12 advisories | highest medium 5 | Vendor patches not checked for 1 of 2 files ${VERIFIED_KERBEROS}`,
      );
    });

    it(`${surface}: names the platform an origin and the caveat apply to`, async () => {
      const value = withKerberos(cases.platform);
      const text = flat(render(value, { surface }));
      expect(text).toContain(
        `MIT Kerberos 1.15.1 (${x86}, ${arm}): 12 advisories, 12 medium (highest 5) ${x86}: ${VERIFIED_KERBEROS} Top:`,
      );
      expect(text).toContain(
        `Vendor patches not checked for MIT Kerberos 1.15.1 ${arm}, OpenSSL.`,
      );
      expect(await batch(value, surface)).toContain(
        `| Vendor patches not checked for ${arm} ${x86}: ${VERIFIED_KERBEROS}`,
      );
    });

    it(`${surface}: keeps each origin with its exact version and platform`, async () => {
      const value = withKerberos(cases.crossed);
      const text = flat(render(value, { surface }));
      // Single reports list each version on its own line.
      expect(text).toContain(
        `MIT Kerberos 1.15.1 (${x86}, ${arm}): 12 advisories, 12 medium (highest 5) ${x86}: ${VERIFIED_KERBEROS} Top:`,
      );
      expect(text).toContain(
        `MIT Kerberos 1.16.0 (${x86}, ${arm}): 12 advisories, 12 medium (highest 5) ${arm}: ${VERIFIED_KERBEROS} Top:`,
      );
      expect(text).toContain(
        `Vendor patches not checked for MIT Kerberos 1.15.1 ${arm}, MIT Kerberos 1.16.0 ${x86}, OpenSSL.`,
      );
      const lines = await batch(value, surface);
      expect(lines).toContain(
        `Vendor patches not checked for 1.15.1 ${arm}, 1.16.0 ${x86} 1.15.1 ${x86}: ${VERIFIED_KERBEROS} 1.16.0 ${arm}: ${VERIFIED_KERBEROS} OpenSSL`,
      );
    });

    it(`${surface}: counts every artifact group of a version and platform`, async () => {
      const value = withKerberos(cases.artifacts);
      expect(flat(render(value, { surface }))).toContain(
        "Vendor patches not checked for MIT Kerberos 1.15.1 (1 of 2 files), OpenSSL.",
      );
      expect(await batch(value, surface)).toContain(
        `| Vendor patches not checked for 1 of 2 files ${VERIFIED_KERBEROS}`,
      );
    });

    it(`${surface}: keeps equal member paths of different artifacts apart`, async () => {
      const value = withKerberos(cases.wheels);
      const text = flat(render(value, { surface }));
      // One wheel's verified build neither covers the other's copy of the
      // path nor hides its declaration.
      expect(text).toContain(
        `MIT Kerberos 1.15.1: 12 advisories, 12 medium (highest 5) ${VERIFIED_KERBEROS} ${DECLARED_KERBEROS} Top:`,
      );
      expect(text).toContain(
        "Vendor patches not checked for MIT Kerberos 1.15.1 (1 of 2 files), OpenSSL.",
      );
      expect(await batch(value, surface)).toContain(
        `| Vendor patches not checked for 1 of 2 files ${VERIFIED_KERBEROS} ${DECLARED_KERBEROS}`,
      );
    });
  }
});

describe("bundled origins in batch text", () => {
  it.each(["cli", "mcp"] as const)(
    "%s: names verified builds per component and limits the caveat to unchecked versions",
    async (surface) => {
      const capture = real["pysqlite3-binary@0.5.4.post2"]!;
      const lower = (origins: DistributionOrigin[]) =>
        origins.map((o) => ({
          ...o,
          evidenceKind: o.evidenceKind.toLowerCase(),
          packageType: o.packageType?.toLowerCase(),
        }));
      const service = createMockPackageIntelligenceService({
        packageVulnerabilitiesBatch: async () =>
          [
            {
              assessment: {
                version: "0.5.4.post2",
                assessmentStatus: "affected",
                assessmentComplete: false,
                assessmentReasons: [],
                coverageGaps: [],
                componentCoverage: (capture.componentCoverage ?? []).map(
                  (row) => ({
                    ...row,
                    distributionOrigins: row.distributionOrigins.length
                      ? lower(row.distributionOrigins)
                      : undefined,
                    reasons: row.reasons.map((reason) => ({
                      ...reason,
                      progress: reason.progress.toLowerCase(),
                    })),
                  }),
                ),
                affectedVulnerabilityCount: 0,
                unknownVulnerabilityCount: 0,
                nonAffectingDisagreementCount: 0,
                upgradePaths: [],
                bundledAdvisoryGroups: capture.bundledAdvisoryGroups.map(
                  (group) => ({
                    component: group.component,
                    componentVersion: group.componentVersion,
                    platform: group.platform,
                    uncertaintyFlags: group.uncertaintyFlags,
                    advisoryIds: group.advisoryIds,
                    memberPaths: group.memberPaths,
                    componentSeveritySummary: { highestScore: 9.8 },
                    ...(group.distributionOrigins.length && {
                      distributionOrigins: lower(group.distributionOrigins),
                    }),
                  }),
                ),
                bundledUpgradeGuidance: null,
                findings: [],
              },
            },
          ] as never,
      });
      const { output: text } = await renderVulnerabilityBatch(
        service,
        prepareVulnerabilityBatch(["pypi:pysqlite3-binary@0.5.4.post2"], {}),
        { surface, width: 100 },
      );
      const flat = text.replace(/\s+/g, " ");
      expect(flat).toContain(
        "SQLite 3.51.1, 3.7.17: 50 advisories | highest critical 9.8 | Vendor patches not checked for 3.51.1 3.7.17: Verified distribution build: centos:7 sqlite 0:3.7.17-8.el7_7.1 (x86_64)",
      );
      expect(count(flat, "Verified distribution build: centos:7 sqlite")).toBe(
        1,
      );
      expect(flat).not.toContain("SBOM");
    },
  );
});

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
  gapOriginLines,
  mergedOriginLines,
  originLabel,
  rowOriginLabels,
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
      regularAffectedVulnerabilityCount: 0,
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

/**
 * The backend shape this client targets: component rows carry effective
 * origins (a declaration a verified build supersedes is left out) and member
 * counts per coordinate. Every declaration in these captures is superseded.
 */
function newShape(
  value: VulnerabilityReport,
  counts: Record<string, [unchecked: number, members: number]>,
): VulnerabilityReport {
  for (const row of value.security?.componentCoverage ?? []) {
    const filtered = row.distributionOrigins?.filter(
      (o) => o.evidenceKind !== "DECLARED_SBOM",
    );
    row.distributionOrigins = filtered?.length ? filtered : undefined;
    const counted = counts[`${row.component} ${row.componentVersion}`];
    if (counted)
      [row.uncheckedVendorPatchMemberCount, row.memberCount] = counted;
  }
  return value;
}

/** Group details verbose text requires, which compact captures omit. */
function verboseGroups(value: VulnerabilityReport): VulnerabilityReport {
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
  return value;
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
const REFERENCE_KERBEROS =
  "The SBOM declares centos package krb5-libs 1.15.1-55.el7_9 (publisher declaration)";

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

  it("renders the backend's effective origins as given", () => {
    const declared = origin({
      evidenceKind: "DECLARED_SBOM",
      release: "1.15.1-55.el7_9",
      stream: null,
      architecture: null,
    });
    // The backend decides which declarations a verified build supersedes.
    expect(compactOriginLabels([origin({}), declared])).toEqual([
      VERIFIED_KERBEROS,
      DECLARED_KERBEROS,
    ]);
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

  it("names a label's platforms unless it holds on every platform of the row", () => {
    const row = (
      platform: string,
      origins: DistributionOrigin[] = [origin({})],
    ) => ({
      component: "MIT Kerberos",
      componentVersion: "1",
      platform,
      distributionOrigins: origins,
    });
    const line = (rows: ReturnType<typeof row>[]) =>
      rowOriginLabels(rows, rows);
    expect(line([row("x86")])).toEqual([VERIFIED_KERBEROS]);
    expect(line([row("x86"), row("arm")])).toEqual([VERIFIED_KERBEROS]);
    expect(line([row("x86"), row("arm", [])])).toEqual([
      `x86: ${VERIFIED_KERBEROS}`,
    ]);
    // Identical lines merge.
    expect(line([row("x86"), row("x86")])).toEqual([VERIFIED_KERBEROS]);
    // Platforms come from the groups: a coverage row on one of two grouped
    // platforms still names its platform.
    expect(rowOriginLabels([row("x86"), row("arm")], [row("x86")])).toEqual([
      `x86: ${VERIFIED_KERBEROS}`,
    ]);
  });

  it("lists the verified builds of one package on one line for the same platforms", () => {
    const builds = (...releases: string[]) =>
      releases.map((release) => origin({ release }));
    const row = (platform: string, origins: DistributionOrigin[]) => ({
      component: "MIT Kerberos",
      componentVersion: "1",
      platform,
      distributionOrigins: origins,
    });
    const line = (...rows: ReturnType<typeof row>[]) =>
      rowOriginLabels(rows, rows);
    const label = (releases: string) =>
      `Verified distribution builds: centos:7 krb5-libs ${releases} (x86_64)`;
    expect(line(row("x86", builds("1-50", "1-51", "1-54")))).toEqual([
      label("1-50, 1-51, 1-54"),
    ]);
    expect(line(row("x86", builds("1-50", "1-51")), row("arm", []))).toEqual([
      `x86: ${label("1-50, 1-51")}`,
    ]);
    // The order of the architectures does not matter.
    const on = (release: string, ...architectures: string[]) =>
      architectures.map((architecture) => origin({ release, architecture }));
    expect(
      line(
        row("x86", [
          ...on("1-50", "x86_64", "aarch64"),
          ...on("1-51", "aarch64", "x86_64"),
        ]),
      ),
    ).toEqual([
      "Verified distribution builds: centos:7 krb5-libs 1-50, 1-51 (x86_64, aarch64)",
    ]);
    // A build on other platforms, of another architecture or package stays apart.
    expect(
      line(row("x86", builds("1-50", "1-51")), row("arm", builds("1-51"))),
    ).toEqual([
      "x86: Verified distribution build: centos:7 krb5-libs 1-50 (x86_64)",
      "Verified distribution build: centos:7 krb5-libs 1-51 (x86_64)",
    ]);
    expect(
      line(
        row("x86", [
          ...builds("1-50"),
          origin({ release: "1-51", architecture: "i686" }),
          origin({ release: "1-52", packageName: "libkadm5" }),
        ]),
      ),
    ).toHaveLength(3);
    // Each declaration says what was not checked for its own release.
    expect(
      line(
        row(
          "x86",
          builds("1-50", "1-51").map((build) => ({
            ...build,
            evidenceKind: "DECLARED_SBOM",
          })),
        ),
      ),
    ).toHaveLength(2);
  });

  it("lists the verified builds of one package on one line above their details", () => {
    const entry = (distributionOrigins: DistributionOrigin[]) => [
      { platform: "x86", distributionOrigins },
    ];
    expect(
      mergedOriginLines(
        entry([
          origin({ release: "1-50", memberPaths: ["a.so"] }),
          origin({ release: "1-51", memberPaths: ["a.so", "b.so"] }),
        ]),
        "",
      ),
    ).toEqual([
      "Verified distribution builds: centos:7 krb5-libs 1-50, 1-51 (x86_64)",
      "  File: a.so",
      "  File: b.so (1-51)",
    ]);
  });
});

describe("bundled origins in package vulnerability text (real dev records)", () => {
  it.each(["cli", "mcp"] as const)(
    "%s: psycopg2-binary names its row's verified build once with the affected Kerberos group",
    (surface) => {
      const value = newShape(report("psycopg2-binary@2.9.13"), {
        "MIT Kerberos 1.15.1": [0, 1],
      });
      const text = render(value, { surface });
      const flat = text.replace(/\s+/g, " ");
      expect(count(flat, VERIFIED_KERBEROS)).toBe(1);
      expect(flat).not.toContain("The SBOM declares");
      expect(flat).toContain(
        `MIT Kerberos 1.15.1: 12 advisories, 12 medium (highest 5) ${VERIFIED_KERBEROS} IDs:`,
      );
      // Compact text counts the undecided advisories; verbose text keeps the
      // backend's distribution reason and IDs.
      expect(flat).toContain(
        "GitHits could not determine whether 14 more bundled advisories apply. Reasons and IDs:",
      );
      expect(flat).not.toContain("no stored distribution fix record");
      const verbose = render(verboseGroups(value), {
        surface,
        verbose: true,
      }).replace(/\s+/g, " ");
      expect(verbose).toContain(
        "14: Verified build centos:7 krb5-libs 0:1.15.1-55.el7_9: Advisory applicability remains unresolved because GitHits has no stored distribution fix record for the listed IDs.",
      );
      for (const id of KERBEROS_UNDECIDED) {
        expect(flat).not.toContain(id);
        expect(verbose).toContain(id);
      }
      // Distribution-fixed advisories are neither affected nor undecided.
      for (const id of Object.keys(RECEIPTS)) expect(flat).not.toContain(id);
      // The row counts no unchecked member; OpenSSL has no row.
      expect(flat).toContain(
        "Affected bundled components (manylinux_2_17_x86_64) Vendor patches not checked for OpenSSL. OpenSSL 3.5.8",
      );
    },
  );

  it("renders today's rows as given: every origin, and the backend's flags", () => {
    // Without member counts or effective origins, text keeps the generic
    // caveat and shows the row's declaration too.
    const flat = render(report("psycopg2-binary@2.9.13")).replace(/\s+/g, " ");
    expect(flat).toContain(
      `MIT Kerberos 1.15.1: 12 advisories, 12 medium (highest 5) ${VERIFIED_KERBEROS} ${DECLARED_KERBEROS} IDs:`,
    );
    expect(count(flat, VERIFIED_KERBEROS)).toBe(1);
    expect(flat).toContain(
      "(manylinux_2_17_x86_64) Vendor patches not checked. OpenSSL 3.5.8",
    );
  });

  it("names the verified build on psycopg-binary without a declaration", () => {
    const flat = render(
      newShape(report("psycopg-binary@3.2.1"), {
        "MIT Kerberos 1.15.1": [0, 1],
      }),
    ).replace(/\s+/g, " ");
    expect(count(flat, VERIFIED_KERBEROS)).toBe(1);
    expect(flat).not.toContain("SBOM");
    expect(flat).toContain("Vendor patches not checked for OpenSSL.");
  });

  it("keeps pysqlite3-binary's two SQLite members separate", () => {
    const text = render(
      newShape(report("pysqlite3-binary@0.5.4.post2"), {
        "SQLite 3.51.1": [1, 1],
        "SQLite 3.7.17": [0, 1],
      }),
    );
    const flat = text.replace(/\s+/g, " ");
    const verified =
      "Verified distribution build: centos:7 sqlite 0:3.7.17-8.el7_7.1 (x86_64)";
    expect(count(flat, verified)).toBe(1);
    const lines = text.split("\n");
    const at = lines.findIndex((line) => line.includes(verified));
    expect(lines[at - 1]).toContain("SQLite 3.7.17: 48 advisories");
    expect(flat).toContain("SQLite 3.51.1: 25 advisories");
    // Every member of 3.51.1 is unchecked, so no file count.
    expect(flat).toContain("Vendor patches not checked for SQLite 3.51.1.");
  });

  it("shows origins on the verbose component row when no affected group is shown", () => {
    const value = newShape(
      report("psycopg2-binary@2.9.13", "non_affecting"),
      {},
    );
    // Compact text only counts the row's advisories.
    expect(render(value, { scope: "non_affecting" })).not.toContain(
      "Verified distribution",
    );
    const text = render(value, { scope: "non_affecting", verbose: true });
    const lines = text.split("\n");
    const at = lines.findIndex((line) =>
      line.includes("Verified distribution"),
    );
    expect(lines[at - 1]).toStartWith("  MIT Kerberos 1.15.1: 14 advisories");
    expect(lines[at]).toBe(`    ${VERIFIED_KERBEROS}`);
    expect(text).not.toContain("The SBOM declares");
  });

  it.each(
    (["unknown", "non_affecting", "disputed"] as const).flatMap((scope) =>
      (["cli", "mcp"] as const).map((surface) => [scope, surface] as const),
    ),
  )(
    "keeps the row's vendor patch caveat in %s verbose text (%s)",
    (scope, surface) => {
      const caveat = (unchecked: number, members: number) => {
        const text = render(
          newShape(report("psycopg2-binary@2.9.13", "non_affecting"), {
            "MIT Kerberos 1.15.1": [unchecked, members],
          }),
          { scope, surface, verbose: true },
        );
        return text
          .split("\n")
          .filter((line) => line.includes("Vendor patches not checked"));
      };
      expect(caveat(1, 2)).toEqual([
        "    Vendor patches not checked for MIT Kerberos 1.15.1 (1 of 2 files).",
      ]);
      expect(caveat(2, 2)).toEqual([
        "    Vendor patches not checked for MIT Kerberos 1.15.1.",
      ]);
      expect(caveat(0, 2)).toEqual([]);
    },
  );

  it("names a coordinate's origins with its compact group, and verbose rows keep theirs", () => {
    const value = verboseGroups(report("psycopg2-binary@2.9.13"));
    const security = value.security!;
    for (const entry of [
      ...(security.bundledAdvisoryGroups ?? []),
      ...(security.componentCoverage ?? []),
    ])
      entry.distributionOrigins = entry.distributionOrigins?.filter(
        (o) => o.evidenceKind === "DECLARED_SBOM",
      );
    const flat = (verbose: boolean) =>
      render(value, { verbose }).replace(/\s+/g, " ");
    expect(count(flat(false), DECLARED_KERBEROS)).toBe(1);
    // Verbose lists them with the affected group and not again with its row.
    expect(count(flat(true), DECLARED_KERBEROS)).toBe(1);
  });

  it("keeps a row origin no group carries in verbose text", () => {
    // The row covers every member of the coordinate; the group only its
    // matched ones.
    const value = verboseGroups(
      newShape(report("psycopg2-binary@2.9.13"), {
        "MIT Kerberos 1.15.1": [0, 2],
      }),
    );
    const [group] = value.security!.bundledAdvisoryGroups ?? [];
    group!.distributionOrigins = undefined;
    const compact = render(value).replace(/\s+/g, " ");
    expect(count(compact, VERIFIED_KERBEROS)).toBe(1);
    const verbose = render(value, { verbose: true });
    const lines = verbose.split("\n");
    // The affected group takes those of the row.
    const row = lines.findIndex((line) =>
      line.startsWith("  MIT Kerberos 1.15.1 (manylinux_2_17_x86_64) | 12"),
    );
    expect(lines.slice(row, row + 4)).toContain(`    ${VERIFIED_KERBEROS}`);
    expect(count(verbose.replace(/\s+/g, " "), VERIFIED_KERBEROS)).toBe(1);
  });

  it("shows no origin line or count caveat for a group without a row", () => {
    const value = newShape(report("psycopg2-binary@2.9.13"), {});
    value.security!.componentCoverage = [];
    const flat = render(value).replace(/\s+/g, " ");
    expect(flat).not.toContain("Verified distribution build");
    // The backend's flags keep the generic caveat.
    expect(flat).toContain(
      "(manylinux_2_17_x86_64) Vendor patches not checked. OpenSSL 3.5.8",
    );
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
    // The backend also sends the component's row, without unresolved
    // advisories and with the same declaration.
    value.security!.componentCoverage = [
      {
        component: "MIT Kerberos",
        componentVersion: "1.15.1",
        platform: "manylinux_2_17_x86_64",
        unresolvedAdvisoryCount: 0,
        continuingAdvisoryCount: 0,
        reasons: [],
        distributionOrigins:
          value.security!.coverageGaps![0]!.distributionOrigins,
        memberCount: 1,
        uncheckedVendorPatchMemberCount: 1,
      },
    ];
    for (const verbose of [false, true]) {
      const flat = render(value, { verbose }).replace(/\s+/g, " ");
      expect(count(flat, "SBOM declares a member")).toBe(1);
      expect(flat).not.toContain("Unresolved bundled advisories");
      expect(flat.includes("Vendor patches not checked for MIT")).toBe(verbose);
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
  it("lists each group's own origins under the backend's flags", () => {
    const value = verboseGroups(report("psycopg2-binary@2.9.13"));
    const text = render(value, { verbose: true });
    const flat = text.replace(/\s+/g, " ");
    expect(flat).toContain(
      "MIT Kerberos 1.15.1 (manylinux_2_17_x86_64) | 12 advisories: 12 medium (highest 5), 1 matching file | identified from the binary, vendor patches not checked",
    );
    expect(flat).toContain(
      "OpenSSL 3.5.8 (manylinux_2_17_x86_64) | 27 advisories: 27 medium (highest 5), 1 matching file | identified from the binary, vendor patches not checked",
    );
    // The group's one file is listed once, after the origins that cover it.
    const lines = text.split("\n");
    const group = lines.findIndex((line) =>
      line.startsWith("  MIT Kerberos 1.15.1 (manylinux_2_17_x86_64) | 12"),
    );
    const at = lines.indexOf(`    ${VERIFIED_KERBEROS}`, group);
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
        // The member's origins as the backend lists them: the assessment
        // used the verified build, and the declaration is kept for reference.
        expect(block.join(" ").replace(/\s+/g, " ")).toContain(
          `File: psycopg2_binary.libs/libkrb5-fcafa220.so.3.3 (1.15.1) ${VERIFIED_KERBEROS} ${REFERENCE_KERBEROS}`,
        );
        expect(block.join(" ")).not.toContain("has not checked");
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

  it("prints a receipt two sources report alike once, and keeps distinct ones", () => {
    const value = receiptReport("psycopg2-binary@2.9.13");
    const [advisory] = value.security!.vulnerabilities ?? [];
    const receipt = advisory!.evidence![0]!;
    const other = structuredClone(receipt);
    other.bundledArtifact!.members[0]!.distributionOrigins![0]!.purl =
      "pkg:rpm/centos/other";
    advisory!.evidence = [receipt, structuredClone(receipt), other];
    value.security!.vulnerabilities = [advisory!];
    const text = render(value, { verbose: true, scope: "non_affecting" });
    expect(count(text, "Evidence: bundled component")).toBe(2);
    expect(text).toContain("Package URL: pkg:rpm/centos/other");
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

  it.each([
    ["verified and declared", [VERIFIED_KERBEROS, REFERENCE_KERBEROS]],
    ["declared only", [DECLARED_KERBEROS]],
    ["verified only", [VERIFIED_KERBEROS]],
  ] as [string, string[]][])(
    "labels a receipt member's %s origins from its own list",
    (_, labels) => {
      const value = receiptReport("psycopg2-binary@2.9.13");
      value.security!.componentCoverage = [];
      const keep: string[] = labels.map((label) =>
        label === VERIFIED_KERBEROS ? "VERIFIED_BUILD" : "DECLARED_SBOM",
      );
      for (const advisory of value.security!.vulnerabilities ?? [])
        for (const member of advisory.evidence?.[0]?.bundledArtifact?.members ??
          [])
          member.distributionOrigins = member.distributionOrigins?.filter((o) =>
            keep.includes(o.evidenceKind),
          );
      const text = render(value, { verbose: true, scope: "non_affecting" });
      const flat = text.replace(/\s+/g, " ");
      // Every receipt lists its member's labels; details come once.
      for (const label of labels) expect(count(flat, label)).toBe(6);
      expect(count(flat, "has not checked")).toBe(
        labels.includes(DECLARED_KERBEROS) ? 6 : 0,
      );
      expect(flat.includes("(publisher declaration)")).toBe(
        labels.includes(REFERENCE_KERBEROS),
      );
    },
  );

  it("lists no receipt in compact text", () => {
    const text = render(receiptReport("psycopg2-binary@2.9.13"), {
      scope: "non_affecting",
    });
    expect(text).not.toContain("Publisher: Red Hat");
    expect(text).not.toContain("Reference:");
  });
});

describe("vendor patch counts", () => {
  const x86 = "manylinux_2_17_x86_64";
  const arm = "manylinux_2_17_aarch64";
  type Row = VulnerabilityComponentCoverage;

  /**
   * psycopg2-binary in the target shape: the Kerberos row's effective
   * origins and counts, varied; OpenSSL has a group and no row.
   */
  function kerberos(
    vary: (
      group: BundledAdvisoryGroup,
      row: Row,
    ) => [BundledAdvisoryGroup[], Row[]],
  ): VulnerabilityReport {
    const value = verboseGroups(newShape(report("psycopg2-binary@2.9.13"), {}));
    const security = value.security!;
    const [group, openssl] = security.bundledAdvisoryGroups ?? [];
    const [groups, rows] = vary(group!, security.componentCoverage![0]!);
    security.bundledAdvisoryGroups = [...groups, openssl!];
    security.componentCoverage = rows;
    return value;
  }
  const counted = (row: Row, unchecked: number, members: number): Row => ({
    ...row,
    uncheckedVendorPatchMemberCount: unchecked,
    memberCount: members,
  });
  const cases = {
    partial: (g: BundledAdvisoryGroup, r: Row) =>
      [[g], [counted(r, 1, 2)]] as [BundledAdvisoryGroup[], Row[]],
    checked: (g: BundledAdvisoryGroup, r: Row) =>
      [[g], [counted(r, 0, 2)]] as [BundledAdvisoryGroup[], Row[]],
    unchecked: (g: BundledAdvisoryGroup, r: Row) =>
      [[g], [counted(r, 2, 2)]] as [BundledAdvisoryGroup[], Row[]],
    covered: (g: BundledAdvisoryGroup, r: Row) =>
      [[g], [counted(r, 1, 1)]] as [BundledAdvisoryGroup[], Row[]],
    // The x86 members are checked; the arm wheel's member is not and has
    // no origin.
    platforms: (g: BundledAdvisoryGroup, r: Row) =>
      [
        [g, { ...g, platform: arm }],
        [
          counted(r, 0, 1),
          {
            ...counted(r, 1, 1),
            platform: arm,
            distributionOrigins: undefined,
          },
        ],
      ] as [BundledAdvisoryGroup[], Row[]],
    // Groups on two platforms and a row on one: the arm group keeps the
    // flag-based caveat, and the x86 row's origin still names its platform.
    partialRows: (g: BundledAdvisoryGroup, r: Row) =>
      [[g, { ...g, platform: arm }], [counted(r, 0, 1)]] as [
        BundledAdvisoryGroup[],
        Row[],
      ],
    // Today's backend: neither counts nor a row for every group.
    noRow: (g: BundledAdvisoryGroup) =>
      [[g], []] as [BundledAdvisoryGroup[], Row[]],
  };

  async function batch(
    value: VulnerabilityReport,
    surface: "cli" | "mcp",
    verbose = false,
  ): Promise<string> {
    const security = value.security!;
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
              componentCoverage: (security.componentCoverage ?? []).map(
                (row) => ({
                  ...row,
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
              findings: [],
              bundledUpgradeGuidance: null,
              bundledAdvisoryGroups: (security.bundledAdvisoryGroups ?? []).map(
                (group) => ({
                  component: group.component,
                  componentVersion: group.componentVersion,
                  platform: group.platform,
                  uncertaintyFlags: group.uncertaintyFlags,
                  advisoryIds: group.componentAdvisories.map(
                    (a) => a.advisoryId,
                  ),
                  componentSeveritySummary: { highestScore: 5 },
                }),
              ),
            },
          },
        ] as never,
    });
    const { output } = await renderVulnerabilityBatch(
      service,
      prepareVulnerabilityBatch(["pypi:psycopg2-binary@2.9.13"], { verbose }),
      { surface, width: 100 },
    );
    // The affected IDs between the lines under test are covered elsewhere.
    return output
      .replace(/\s+/g, " ")
      .replace(/(\(highest 5\).*?) IDs: CVE-[\d-]+(?:, CVE-[\d-]+)*/g, "$1");
  }
  const flat = (text: string) => text.replace(/\s+/g, " ");
  const rowCaveat = (value: VulnerabilityReport, surface: "cli" | "mcp") =>
    flat(render(value, { surface, verbose: true })).match(
      /Vendor patches not checked for MIT Kerberos.*?\.(?= |$)/g,
    ) ?? [];

  const batchRowCaveat = (text: string): string[] =>
    text.match(
      /(?<!components \([^)]*\) )Vendor patches not checked for MIT Kerberos.*?\.(?= |$)/g,
    ) ?? [];

  for (const surface of ["cli", "mcp"] as const) {
    it.each([
      [
        "partial",
        ["Vendor patches not checked for MIT Kerberos 1.15.1 (1 of 2 files)."],
      ],
      // The group lists one of the two files, so it cannot speak for both.
      ["unchecked", ["Vendor patches not checked for MIT Kerberos 1.15.1."]],
      ["checked", []],
      ["noRow", []],
    ] as const)(
      `${surface}: prints a verbose row's count as given (%s)`,
      async (name, expected) => {
        const value = kerberos(cases[name]);
        expect(rowCaveat(value, surface)).toEqual([...expected]);
        // In a batch the section's opening caveat has the count, so the row
        // does not repeat it.
        const text = await batch(value, surface, true);
        expect(batchRowCaveat(text)).toEqual([]);
        for (const line of expected)
          expect(text).toContain(line.replace("for ", "for OpenSSL, "));
      },
    );

    it(`${surface}: leaves a row's caveat to the group that covers its files`, async () => {
      const value = kerberos(cases.covered);
      expect(rowCaveat(value, surface)).toEqual([]);
      expect(flat(render(value, { surface, verbose: true }))).toMatch(
        /MIT Kerberos 1\.15\.1 \([^|]*\| 12 advisories[^|]*\|[^|]*vendor patches not checked/,
      );
      expect(batchRowCaveat(await batch(value, surface, true))).toEqual([]);
    });

    it(`${surface}: names a row's origins once per batch mode`, async () => {
      const value = kerberos(cases.partial);
      const compact = await batch(value, surface);
      expect(count(compact, VERIFIED_KERBEROS)).toBe(1);
      expect(compact).toContain(
        `Vendor patches not checked for OpenSSL, MIT Kerberos 1.15.1 (1 of 2 files). OpenSSL 3.5.8: 27 advisories (highest 5) MIT Kerberos 1.15.1: 12 advisories (highest 5) ${VERIFIED_KERBEROS}`,
      );
      // Verbose rows list the full origin; the summary line adds no label.
      const verbose = await batch(value, surface, true);
      expect(count(verbose, VERIFIED_KERBEROS)).toBe(1);
      expect(verbose).toContain(
        `MIT Kerberos 1.15.1: 14 advisories, some with several reasons ${VERIFIED_KERBEROS} File: psycopg2_binary.libs/libkrb5-fcafa220.so.3.3 Source package: krb5`,
      );
      expect(verbose).toContain(
        "Vendor patches not checked for OpenSSL, MIT Kerberos 1.15.1 (1 of 2 files). OpenSSL 3.5.8: 27 advisories (highest 5) MIT Kerberos 1.15.1: 12 advisories (highest 5) ",
      );
    });

    it(`${surface}: names the unchecked members the row counts`, async () => {
      const value = kerberos(cases.partial);
      expect(flat(render(value, { surface }))).toContain(
        "Vendor patches not checked for OpenSSL, MIT Kerberos 1.15.1 (1 of 2 files).",
      );
      expect(await batch(value, surface)).toContain(
        "Vendor patches not checked for OpenSSL, MIT Kerberos 1.15.1 (1 of 2 files).",
      );
    });

    it(`${surface}: leaves out a component whose row counts no unchecked member`, async () => {
      const value = kerberos(cases.checked);
      expect(flat(render(value, { surface }))).toContain(
        "Vendor patches not checked for OpenSSL.",
      );
      expect(await batch(value, surface)).toContain(
        `Vendor patches not checked for OpenSSL. OpenSSL 3.5.8: 27 advisories (highest 5) MIT Kerberos 1.15.1: 12 advisories (highest 5) ${VERIFIED_KERBEROS}`,
      );
    });

    it(`${surface}: names a version without a file count when all its members are unchecked`, async () => {
      const value = kerberos(cases.unchecked);
      expect(flat(render(value, { surface }))).toContain(
        "Vendor patches not checked for OpenSSL, MIT Kerberos 1.15.1.",
      );
      expect(await batch(value, surface)).toContain(
        "Vendor patches not checked for OpenSSL, MIT Kerberos 1.15.1.",
      );
    });

    it(`${surface}: names the platform a row's origins and count apply to`, async () => {
      const value = kerberos(cases.platforms);
      const text = flat(render(value, { surface }));
      expect(text).toContain(
        `MIT Kerberos 1.15.1: 12 advisories, 12 medium (highest 5) ${x86}: ${VERIFIED_KERBEROS} IDs:`,
      );
      expect(text).toContain(
        `Vendor patches not checked for OpenSSL, MIT Kerberos 1.15.1 (${arm}).`,
      );
      expect(await batch(value, surface)).toContain(
        `Vendor patches not checked for OpenSSL, MIT Kerberos 1.15.1 (${arm}). A row without platforms covers every checked platform. OpenSSL 3.5.8 (${x86}): 27 advisories (highest 5) MIT Kerberos 1.15.1: 12 advisories (highest 5) ${x86}: ${VERIFIED_KERBEROS}`,
      );
    });

    it(`${surface}: names the platform of a row when another grouped platform has none`, async () => {
      const value = kerberos(cases.partialRows);
      const text = flat(render(value, { surface }));
      expect(text).toContain(
        `MIT Kerberos 1.15.1: 12 advisories, 12 medium (highest 5) ${x86}: ${VERIFIED_KERBEROS} IDs:`,
      );
      expect(text).toContain(
        `Vendor patches not checked for OpenSSL, MIT Kerberos 1.15.1 (${arm}).`,
      );
      expect(await batch(value, surface)).toContain(
        `Vendor patches not checked for OpenSSL, MIT Kerberos 1.15.1 (${arm}). A row without platforms covers every checked platform. OpenSSL 3.5.8 (${x86}): 27 advisories (highest 5) MIT Kerberos 1.15.1: 12 advisories (highest 5) ${x86}: ${VERIFIED_KERBEROS}`,
      );
    });

    it(`${surface}: keeps the generic caveat and no origin line for a group without a row`, async () => {
      const value = kerberos(cases.noRow);
      const text = flat(render(value, { surface }));
      expect(text).not.toContain("Verified distribution build");
      expect(text).toContain(
        "(manylinux_2_17_x86_64) Vendor patches not checked. OpenSSL 3.5.8",
      );
      const lines = await batch(value, surface);
      expect(lines).toContain(
        "Vendor patches not checked. OpenSSL 3.5.8: 27 advisories (highest 5) MIT Kerberos 1.15.1: 12 advisories (highest 5)",
      );
      expect(lines).not.toContain("Verified distribution build");
    });
  }
});

describe("bundled origins in batch text", () => {
  it.each(["cli", "mcp"] as const)(
    "%s: names the rows' verified builds per version and the unchecked versions",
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
                // The target shape: effective origins and member counts.
                componentCoverage: (capture.componentCoverage ?? []).map(
                  (row) => ({
                    ...row,
                    ...(row.componentVersion === "3.51.1"
                      ? { uncheckedVendorPatchMemberCount: 1, memberCount: 1 }
                      : { uncheckedVendorPatchMemberCount: 0, memberCount: 1 }),
                    distributionOrigins: row.distributionOrigins.length
                      ? lower(
                          row.distributionOrigins.filter(
                            (o) => o.evidenceKind !== "DECLARED_SBOM",
                          ),
                        )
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
                    componentSeveritySummary: { highestScore: 9.8 },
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
        "Vendor patches not checked for SQLite 3.51.1. SQLite ",
      );
      // A row of its own per version, so the build needs no version prefix.
      expect(flat).toMatch(
        /SQLite 3\.7\.17: \d+ advisories \(highest 9\.8\) Verified distribution build: centos:7 sqlite 0:3\.7\.17-8\.el7_7\.1 \(x86_64\)/,
      );
      expect(flat).toMatch(
        /SQLite 3\.51\.1: \d+ advisor\w+ \(highest 9\.8\) IDs:/,
      );
      expect(count(flat, "Verified distribution build: centos:7 sqlite")).toBe(
        1,
      );
      expect(flat).not.toContain("SBOM");
    },
  );
});

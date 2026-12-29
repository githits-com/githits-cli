import { describe, expect, it } from "bun:test";
import type {
  VulnerabilityEvidence,
  VulnerabilityReport,
} from "@githits/core-internal";
import advisoryRecordUrls from "../../../../crates/githits-api/tests/fixtures/advisory-record-urls.json";
import bundledRanking from "../../../../crates/githits-api/tests/fixtures/bundled-component-ranking.json";
import { verifiedPaths } from "../../../core-internal/src/services/upgrade-path-test-helpers.js";
import { createMockPackageIntelligenceService } from "../services/test-helpers.js";
import {
  prepareVulnerabilityBatch,
  renderVulnerabilityBatch,
} from "./package-vulnerabilities-batch.js";
import {
  buildPackageVulnerabilitiesSuccessPayload,
  formatPackageVulnerabilitiesTerminal,
} from "./package-vulnerabilities-response.js";

function fixture(): VulnerabilityReport {
  const evidence: VulnerabilityEvidence = {
    kind: "REPOSITORY_COMMIT",
    relationship: "RELATED",
    sourceId: "CVE-original",
    assessmentStatus: "AFFECTED",
    complete: true,
    reasons: [],
    affectedEntryIndices: [0],
    repositoryUrl: "https://github.com/example/mono",
    commitSha: "a".repeat(40),
    proofKind: "RELEASE",
    sourceModifiedNs: "1790000000123456789",
    contentDigest: "digest-current",
    assessedContentDigest: "digest-assessed",
    evaluatedAt: null,
    checkedAt: null,
    sourceStale: null,
    withdrawnAt: null,
  };
  return {
    package: { registry: "NPM", name: "example", version: "1" },
    security: {
      assessmentComplete: false,
      assessmentReasons: ["RELATED_APPLICABILITY_UNPROVED"],
      assessmentStatus: "AFFECTED",
      affectedVulnerabilityCount: 1,
      nonAffectingVulnerabilityCount: 0,
      unknownVulnerabilityCount: 0,
      allVulnerabilityCount: 1,
      currentVersionAffected: true,
      ...verifiedPaths("2"),
      vulnerabilities: [
        {
          osvId: "GHSA-package",
          relationship: "PACKAGE",
          assessmentStatus: "AFFECTED",
          assessmentComplete: true,
          affectsInspectedVersion: true,
          severityScore: 7.5,
          summary: "Canonical package severity and summary",
          evidence: [evidence],
        },
      ],
    },
    related: {
      totalCount: 1,
      vulnerabilities: [
        {
          osvId: "CVE-related",
          relationship: "RELATED",
          assessmentStatus: "NOT_ASSESSED",
          assessmentComplete: false,
          affectsInspectedVersion: false,
          severityScore: 9.8,
          summary: "Other component's confirmed advisory",
          evidence: [evidence],
        },
      ],
    },
  };
}
describe("ordinary package and Related output", () => {
  it("omits only empty Related groups in compact JSON", () => {
    const report = fixture();
    const compact = () =>
      buildPackageVulnerabilitiesSuccessPayload(report, { compactJson: true });
    expect(compact().related?.advisories[0]?.id).toBe("CVE-related");
    report.related = { totalCount: 0, vulnerabilities: [] };
    expect(compact()).not.toHaveProperty("related");
    expect(buildPackageVulnerabilitiesSuccessPayload(report).related).toEqual({
      totalCount: 0,
      advisories: [],
    });
  });

  it("encodes record URLs for the same advisory IDs as the native client", () => {
    const report = fixture();
    const security = report.security;
    const row = security?.vulnerabilities?.[0];
    if (!security || !row) throw new Error("Missing advisory fixture");
    security.vulnerabilities = advisoryRecordUrls.map(({ id }) => ({
      ...row,
      osvId: id,
    }));
    const compact = buildPackageVulnerabilitiesSuccessPayload(report, {
      compactJson: true,
    });
    const links = new Map(
      compact.advisories?.map(({ id, advisoryUrl }) => [id, advisoryUrl]),
    );
    for (const { id, url } of advisoryRecordUrls)
      expect(links.get(id)).toBe(url);
  });

  it("gives a Related advisory its check once and keeps the others' section", () => {
    const r = fixture();
    const gap = (advisoryId: string, message: string) => ({
      check: "repository_revision",
      reason: "fixture",
      message,
      nextStep: "Check the fixing commit.",
      advisoryId,
    });
    r.security!.coverageGaps = [
      gap("CVE-related", "Fixture check."),
      gap("CVE-unlisted", "Other check."),
    ];
    for (const surface of ["cli", "mcp"] as const) {
      const text = (verbose: boolean) =>
        formatPackageVulnerabilitiesTerminal(r, {
          surface,
          verbose,
          terminalWidth: 120,
        });
      const compact = text(false);
      expect(compact).toMatch(
        /Related vulnerabilities[\s\S]*CVE-related[\s\S]*reason +Fixture check\. Check the fixing commit\.[\s\S]*1 undecided advisory[\s\S]*Other check\./,
      );
      expect(compact.split("Fixture check.")).toHaveLength(2);
      expect(compact).not.toMatch(
        /2 undecided|Assessment incomplete|not established as affecting/,
      );
      // Verbose text places them the same way.
      const verbose = text(true);
      expect(verbose).toMatch(
        /CVE-related[\s\S]*reason +Fixture check\. Check the fixing commit\.[\s\S]*1 undecided advisory[\s\S]*Other check\./,
      );
      expect(verbose.split("Fixture check.")).toHaveLength(2);
    }
  });

  it("states each repeated check once above the Related rows, with its IDs", () => {
    const r = fixture();
    const [row] = r.related!.vulnerabilities;
    r.related!.vulnerabilities = [1, 2, 3, 4, 5].map((n) => ({
      ...row!,
      osvId: `CVE-2030-000${n}`,
    }));
    r.related!.totalCount = 5;
    const gap = (n: number, message: string) => ({
      check: "repository_revision",
      reason: "fixture",
      message,
      nextStep: "Check it.",
      advisoryId: `CVE-2030-000${n}`,
    });
    r.security!.coverageGaps = [
      gap(1, "First check."),
      gap(2, "First check."),
      gap(3, "Second check."),
      gap(4, "Second check."),
      gap(4, "Own check."),
    ];
    const text = formatPackageVulnerabilitiesTerminal(r, {
      terminalWidth: 100,
    });
    expect(text).toContain(
      [
        "Related vulnerabilities (package applicability unproved)",
        "  First check. Check it.",
        "    IDs: CVE-2030-0001, CVE-2030-0002",
        "",
        "  Second check. Check it.",
        "    IDs: CVE-2030-0003, CVE-2030-0004",
        "",
        "  critical",
      ].join("\n"),
    );
    for (const message of ["First check.", "Second check.", "Own check."])
      expect(text.split(message)).toHaveLength(2);
    expect(text).toMatch(
      /CVE-2030-0004\n[^\n]*\n +reason +Own check\. Check it\./,
    );
  });

  it("renders history without inventing an inspected release", () => {
    const r = fixture();
    r.package.version = null;
    r.security!.assessmentStatus = "NOT_ASSESSED";
    r.security!.currentVersionAffected = undefined;
    r.security!.affectedVulnerabilityCount = 0;
    expect(buildPackageVulnerabilitiesSuccessPayload(r).version).toBeNull();
    expect(formatPackageVulnerabilitiesTerminal(r)).toContain(
      "no release selected",
    );
  });
  it.each(["cli", "mcp"] as const)(
    "uses ordinary %s advisory rows and keeps provenance out of compact text",
    (surface) => {
      const r = fixture();
      const text = formatPackageVulnerabilitiesTerminal(r, { surface });
      for (const word of [
        "1 advisory affects this version",
        "GHSA-package",
        "Canonical package severity",
        "Related vulnerabilities",
        "CVE-related",
        "Other component's confirmed advisory",
        "package applicability unproved",
      ])
        expect(text).toContain(word);
      expect(text).not.toMatch(
        /digest-current|REPOSITORY_COMMIT|\[non-affecting\]/,
      );
      expect(text).not.toMatch(/Coverage:|Assessment coverage is incomplete/);
    },
  );
  it.each(["cli", "mcp"] as const)(
    "wraps PyPI advisory summaries and identifies withdrawn rows in compact %s text",
    (surface) => {
      const summary =
        "Requests has Insecure Temp File Reuse in its extract_zipped_paths() utility function";
      const report: VulnerabilityReport = {
        package: { registry: "PYPI", name: "requests", version: "2.31.0" },
        security: {
          affectedVulnerabilityCount: 2,
          nonAffectingVulnerabilityCount: 0,
          allVulnerabilityCount: 2,
          currentVersionAffected: true,
          vulnerabilities: [
            {
              osvId: "GHSA-gc5v-m9x4-r6x2",
              summary,
              withdrawnAt: "2026-03-26",
              affectsInspectedVersion: true,
            },
            {
              osvId: "GHSA-active",
              summary: "Short summary",
              affectsInspectedVersion: true,
            },
          ],
        },
      };
      const plain = formatPackageVulnerabilitiesTerminal(report, {
        surface,
        terminalWidth: 80,
      });
      const lines = plain.split("\n");
      const header = lines.findIndex((line) => line.includes("GHSA-gc5v"));
      expect(lines[header]).toContain("[withdrawn]");
      // Short titles still take their own row, like wrapped ones.
      const active = lines.findIndex((line) => line.includes("GHSA-active"));
      expect(lines[active]).toEndWith("[affects this version]");
      expect(lines[active + 1]).toBe("    Short summary");
      expect(
        lines
          .slice(header + 1, header + 3)
          .map((line) => line.trim())
          .join(" "),
      ).toBe(summary);
      expect(
        lines.slice(header, header + 3).every((line) => line.length <= 80),
      ).toBe(true);
      const wide = formatPackageVulnerabilitiesTerminal(report, {
        surface,
        useColors: true,
        terminalWidth: 180,
      });
      const wideLines = wide.split("\n");
      const wideHeader = wideLines.findIndex((line) =>
        line.includes("GHSA-gc5v"),
      );
      expect(wideLines[wideHeader]).not.toContain(summary);
      expect(wideLines[wideHeader + 1]).toBe(`    ${summary}`);
    },
  );

  it("shows the three highest scoring component advisories with stable ties", () => {
    const report = fixture();
    const security = report.security!;
    const { highest_score, scores } = bundledRanking.component_severity;
    const componentAdvisories = scores.flatMap((group) =>
      group.advisory_ids.map((advisoryId) => ({
        advisoryId,
        severityScore: group.score,
        severityType: group.score_type,
        severityBand: group.band.toUpperCase(),
      })),
    );
    security.bundledAdvisoryGroups = [
      {
        component: "SQLite",
        componentVersion: "3.50.1",
        platform: "Linux x64",
        artifactPath: "/fixture.whl",
        matchBasis: "VERIFIED_NATIVE_IDENTITY",
        uncertaintyFlags: [],
        upstreamCommit: null,
        advisoryCount: componentAdvisories.length,
        componentSeveritySummary: {
          highestScore: highest_score,
          critical: 1,
          high: 3,
          medium: 0,
          low: 1,
          unscored: 1,
        },
        componentAdvisories,
      },
    ];
    const output = formatPackageVulnerabilitiesTerminal(report, {
      terminalWidth: 80,
    });
    expect(output.split("\n")).toContain(bundledRanking.expected_ranked_line);
    const compact = buildPackageVulnerabilitiesSuccessPayload(report, {
      compactJson: true,
    });
    expect(compact.bundledAdvisoryGroups?.[0]).toHaveProperty(
      "componentSeverity",
      {
        highestScore: highest_score,
        scores: scores.map(({ band, score, score_type, advisory_ids }) => ({
          band,
          score,
          scoreType: score_type,
          advisoryIds: advisory_ids,
        })),
      },
    );
    expect(compact.bundledAdvisoryGroups?.[0]).not.toHaveProperty("advisories");
  });

  it("distinguishes package upgrade verdicts from component fixes", () => {
    const report = fixture();
    const security = report.security!;
    const component = {
      component: "SQLite",
      candidateVersions: ["3.54.1"],
      clearedAdvisoryCount: 2,
      remainingAdvisoryIds: [] as string[],
      unresolvedAdvisoryIds: [] as string[],
      introducedAdvisoryIds: [] as string[],
    };
    const group = {
      component: "SQLite",
      componentVersion: "3.51.0",
      platform: "linux-x64",
      artifactPath: "a.whl",
      matchBasis: "VERIFIED_NATIVE_IDENTITY",
      uncertaintyFlags: [],
      upstreamCommit: "0123456789abcdef",
      advisoryCount: 2,
      componentAdvisories: ["A", "B"].map((advisoryId) => ({
        advisoryId,
        severityScore: null,
      })),
      componentSeveritySummary: {
        highestScore: null,
        critical: 0,
        high: 0,
        medium: 0,
        low: 0,
        unscored: 2,
      },
    };
    security.bundledAdvisoryGroups = [group, { ...group, platform: "macOS" }];
    const candidate = {
      version: "2",
      status: "VERIFIED",
      requiredGlibcVersion: null as string | null,
      components: [component],
    };
    security.bundledUpgradeGuidance = {
      status: "VERIFIED_REPLACEMENT_AVAILABLE",
      candidates: [candidate],
      upstreamReleases: [
        {
          component: "SQLite",
          advisoryIds: ["A", "B"],
          newestRelease: "3.55",
          fixedRelease: "3.54.1",
          checkedAt: "2026-12-15T00:00:00Z",
        },
      ],
      coverageGaps: [],
    };
    const render = (verbose = false, surface: "cli" | "mcp" = "cli") =>
      formatPackageVulnerabilitiesTerminal(report, {
        surface,
        verbose,
        terminalWidth: 40,
      }).replace(/\s+/g, " ");
    for (const surface of ["cli", "mcp"] as const) {
      for (const verbose of [false, true]) {
        const text = render(verbose, surface);
        expect(text).toContain(
          "Upgrade to 2 (SQLite 3.54.1) fixes both bundled advisories (verified).",
        );
        // The evidence repeats the upgrade only in verbose text.
        expect(
          text.match(
            /Upgrade: example 2 bundles SQLite 3.54.1, fixes 2 of 2/g,
          ) ?? [],
        ).toHaveLength(verbose ? 1 : 0);
        if (!verbose) expect(text).not.toContain("Upstream:");
        expect(text.includes("upstream commit 0123456789ab")).toBe(verbose);
        expect(text).not.toContain("once this package ships");
        // The bundled sentence does not say what the backend doubts.
        expect(text).not.toContain("2 fixes all of these advisories");
        for (const [evidence, qualified] of [
          [
            { sourceNamedVersion: "2.b" },
            "Upgrade to 2 fixes all of these advisories; an advisory names 2.b, another build of the same release.",
          ],
          [
            { prerelease: null },
            "Newer version 2 fixes all of these advisories; GitHits could not tell whether 2 is a prerelease.",
          ],
          [
            { prerelease: true },
            "Prerelease 2 fixes all of these advisories; no stable release is verified.",
          ],
        ] as const) {
          Object.assign(security, verifiedPaths({ version: "2", ...evidence }));
          expect(render(verbose, surface)).toContain(qualified);
        }
        Object.assign(security, verifiedPaths("2"));
        expect(text).not.toContain("Candidate fix version:");
        expect(text).toContain(
          surface === "cli" ? "pkg upgrade-review" : "pkg_upgrade_review",
        );
      }
    }
    const guidance = security.bundledUpgradeGuidance;
    const original = security.bundledAdvisoryGroups;
    security.bundledAdvisoryGroups = [
      ...original,
      {
        ...group,
        component: "Other",
        platform: "windows",
        uncertaintyFlags: ["DOWNSTREAM_PATCH_STATE"],
        componentAdvisories: [
          { advisoryId: "B", severityScore: null },
          { advisoryId: "C", severityScore: null },
        ],
      },
    ];
    guidance.candidates = [
      {
        ...candidate,
        status: "PARTIAL",
        components: [
          component,
          {
            ...component,
            component: "Other",
            clearedAdvisoryCount: 1,
            remainingAdvisoryIds: ["B"],
          },
        ],
      },
      { ...candidate, version: "3", status: "INCOMPATIBLE_PLATFORM" },
    ];
    expect(render()).toContain(
      "Upgrade to 2 fixes 2 of 3 bundled advisories; 3 has no compatible build.",
    );
    // The verdict opens the report and the caveat opens the section.
    expect(render().replace(/\s+/g, " ")).toMatch(
      /Upgrade to 2 fixes 2 of 3 .*Affected bundled components Vendor patches not checked for Other\. .* Other .*IDs: B, C /,
    );
    guidance.candidates[1]!.status = "CHECKS_IN_PROGRESS";
    expect(render()).toContain("; 3 is still being checked.");
    guidance.candidates[0]!.components[1]!.unresolvedCandidateAdvisoryIds = [
      "A",
      "D",
    ];
    expect(render()).toContain(
      "Upgrade to 2 fixes 1 of 3 bundled advisories (outcome unknown for 1 of the 3);",
    );
    guidance.candidates = [candidate];
    expect(render()).toContain(
      "No upgrade is confirmed to fix the bundled advisories: 2 could not be compared.",
    );
    expect(render()).toContain("Upstream: 2 fixed in 3.54.1");
    security.bundledAdvisoryGroups = original;
    guidance.candidates = [
      { ...candidate, status: "PARTIAL", packageCheck: "AFFECTED" },
    ];
    expect(render()).toContain(
      "fixes both bundled advisories (package itself affected).",
    );
    guidance.candidates = [candidate];
    security.upgradePaths = [];
    const helpful = {
      ...candidate,
      status: "PARTIAL",
      packageCheck: "NON_AFFECTING",
      components: [
        { ...component, clearedAdvisoryCount: 1, remainingAdvisoryIds: ["B"] },
      ],
    };
    guidance.candidates = [helpful];
    for (const verbose of [false, true]) {
      expect(render(verbose)).toContain("--to '2'");
      expect(render(verbose, "mcp")).toContain('target_version="2"');
    }
    const regular = security.vulnerabilities;
    security.vulnerabilities = [];
    expect(render()).toContain("--to '2'");
    expect(render(false, "mcp")).toContain('target_version="2"');
    security.vulnerabilities = regular;
    for (const blocked of [
      { packageCheck: "AFFECTED" },
      { packageCheck: "UNKNOWN" },
      { status: "UNVERIFIED" },
      { requiredGlibcVersion: "2.30" },
    ]) {
      guidance.candidates = [{ ...helpful, ...blocked }];
      expect(render()).toContain("--to TARGET");
    }
    guidance.candidates = [helpful, { ...helpful, version: "3" }];
    expect(render()).toContain("--to TARGET");
    security.upgradePaths = ["4"];
    expect(render()).toContain("--to '4'");
    security.upgradePaths = [];
    guidance.candidates = [candidate];
    candidate.status = "CONDITIONAL_PLATFORM";
    candidate.requiredGlibcVersion = "2.28";
    expect(render()).toContain(
      "fixes both bundled advisories, requires glibc 2.28+.",
    );
    candidate.status = "PARTIAL";
    candidate.requiredGlibcVersion = null;
    expect(render()).toContain("other checks failed or incomplete");
    component.clearedAdvisoryCount = 1;
    component.unresolvedAdvisoryIds = ["B"];
    expect(render()).toContain(
      "fixes 1 of 2 bundled advisories (outcome unknown for 1 of the 2).",
    );
    component.clearedAdvisoryCount = 0;
    component.remainingAdvisoryIds = ["A"];
    component.introducedAdvisoryIds = ["C", "D"];
    candidate.status = "STILL_AFFECTED";
    expect(render()).toContain(
      "No upgrade is confirmed to fix the bundled advisories: 2 leaves 1 and adds 2 (outcome unknown for 1 of the 2).",
    );
    component.remainingAdvisoryIds = [];
    component.introducedAdvisoryIds = [];
    component.unresolvedAdvisoryIds = ["A", "B"];
    for (const verbose of [false, true]) {
      expect(render(verbose)).toContain(
        verbose
          ? "Upgrade: example 2 still affected, SQLite fixes unverified (outcome unknown for all 2)"
          : "2 has no confirmed fixes (outcome unknown for all 2, still affected).",
      );
      expect(render(verbose)).not.toContain("does not help");
    }
    candidate.components = [];
    for (const [status, label] of [
      ["INCOMPATIBLE_PLATFORM", "has no compatible build"],
      ["CHECKS_IN_PROGRESS", "is still being checked"],
      ["UNVERIFIED", "is unverified"],
      ["FUTURE", "has an unknown verdict"],
    ] as const) {
      candidate.status = status;
      expect(render()).toContain(
        `No upgrade is confirmed to fix the bundled advisories: 2 ${label}.`,
      );
    }
    security.bundledUpgradeGuidance.candidates = [];
    security.bundledUpgradeGuidance.status = "NO_NEWER_STABLE_RELEASE";
    expect(render()).toContain(
      "No upgrade is available: there is no newer stable example release.",
    );
    security.bundledUpgradeGuidance.status = "NO_FIXED_UPSTREAM_RELEASE";
    expect(render()).toContain("Upstream: 2 fixed in 3.54.1");
  });

  it("omits paths from compact text and lists all paths in JSON", () => {
    const report = fixture();
    const path =
      "package/native libraries/_sqlite3.cpython-311-x86_64-linux-gnu.so";
    const group = {
      component: "SQLite",
      componentVersion: "3.46.1",
      platform: "linux-x64",
      artifactPath: "/fixture.whl",
      matchBasis: "VERIFIED_NATIVE_IDENTITY",
      upstreamCommit: null,
      uncertaintyFlags: ["DOWNSTREAM_PATCH_STATE"],
      memberPaths: [path, "package/bind\ting.so"],
      advisoryCount: 1,
      componentAdvisories: [
        {
          advisoryId: "CVE-example",
          severityScore: null,
          severityType: null,
          severityBand: "UNSCORED",
        },
      ],
      componentSeveritySummary: {
        highestScore: null,
        critical: 0,
        high: 0,
        medium: 0,
        low: 0,
        unscored: 1,
      },
    };
    const other = {
      ...group,
      uncertaintyFlags: ["OPTIONAL_FEATURE_APPLICABILITY"],
      memberPaths: ["lib/one.so", "lib/two.so", "lib/three.so"],
    };
    report.security!.bundledAdvisoryGroups = [group, other];
    const compact = buildPackageVulnerabilitiesSuccessPayload(report, {
      compactJson: true,
    });
    expect(
      compact.bundledAdvisoryGroups?.map((row) => row.memberPaths),
    ).toEqual([group.memberPaths, other.memberPaths]);
    for (const surface of ["cli", "mcp"] as const) {
      const text = formatPackageVulnerabilitiesTerminal(report, {
        surface,
        terminalWidth: 40,
      });
      expect(text).not.toContain("File:");
      expect(text).not.toContain("lib/one.so");
      expect(text).not.toContain("optional feature");
      expect(text).toContain("1 advisory, 1 unrated");
    }
    report.security!.bundledUpgradeGuidance = {
      candidates: [],
      status: "CHECKS_IN_PROGRESS",
      coverageGaps: [],
      upstreamReleases: [
        {
          component: "SQLite",
          advisoryIds: ["CVE-example"],
          newestRelease: "3.55.0",
          fixedRelease: null,
          checkedAt: "2026-12-15T20:01:00Z",
        },
      ],
    };
    report.security!.bundledAdvisoryGroups = [
      group,
      {
        ...group,
        platform: "macOS",
        memberPaths: [...group.memberPaths].reverse(),
      },
      { ...group, platform: "windows", memberPaths: ["lib/other.dll"] },
    ];
    const merged = formatPackageVulnerabilitiesTerminal(report);
    // Identical on every platform, so none is named.
    expect(merged).toContain("  SQLite 3.46.1: 1 advisory, 1 unrated\n");
    expect(merged).not.toContain("File:");
    expect(merged.match(/No fix yet:/g)).toHaveLength(1);
    report.security!.bundledAdvisoryGroups = [other];
    expect(formatPackageVulnerabilitiesTerminal(report)).toContain(
      "Requires an optional feature",
    );
  });

  describe("publishers of bundled matches", () => {
    const paths = ["lib/libcrypto.so.3", "lib/libssl.so.3"];
    /** Each advisory lists, per publisher, the files its record matches. */
    const reportOf = (
      advisories: Record<string, Record<string, string[]>>,
    ): VulnerabilityReport => {
      const report = fixture();
      const regular = report.security!.vulnerabilities![0]!;
      const ids = Object.keys(advisories);
      const proof = {
        matchBasis: "LINKED_CODE" as const,
        uncertaintyFlags: [],
      };
      const group = {
        component: "OpenSSL",
        componentVersion: "3.1.1",
        platform: "linux-x64",
        artifactPath: "/example.whl",
        artifactDigest: "sha256:example",
        ...proof,
        upstreamCommit: null,
        memberPaths: paths,
        advisoryCount: ids.length,
        componentAdvisories: ids.map((advisoryId) => ({
          advisoryId,
          severityScore: null,
          severityType: null,
          severityBand: "UNSCORED",
        })),
        componentSeveritySummary: {
          highestScore: null,
          critical: 0,
          high: 0,
          medium: 0,
          low: 0,
          unscored: ids.length,
        },
      };
      report.security!.bundledAdvisoryGroups = [group];
      report.related = undefined;
      report.bundled = {
        vulnerabilities: ids.map((osvId) => ({
          ...regular,
          osvId,
          evidence: Object.entries(advisories[osvId]!).map(
            ([sourcePublisher, files]) => ({
              ...regular.evidence![0]!,
              kind: "BUNDLED_COMPONENT",
              relationship: "PACKAGE",
              sourceId: osvId,
              ...(sourcePublisher && { sourcePublisher }),
              bundledArtifact: {
                path: group.artifactPath,
                sha512: "example",
                artifactDigest: group.artifactDigest,
                ...proof,
                component: group.component,
                platform: group.platform,
                members: files.map((path) => ({
                  path,
                  version: group.componentVersion,
                  symbols: [],
                  upstreamCommit: null,
                })),
                replacement: null,
              },
            }),
          ),
        })),
      };
      return report;
    };
    const rows = (report: VulnerabilityReport, surface: "cli" | "mcp") =>
      formatPackageVulnerabilitiesTerminal(report, {
        verbose: true,
        surface,
        terminalWidth: 200,
      })
        .split("\n")
        .filter((line) => /File:|^ {4}CVE-/.test(line));

    for (const surface of ["cli", "mcp"] as const)
      it(`prints a file once with every publisher in ${surface} text`, () => {
        const both = { OSV: paths, CVE_LIST: paths };
        expect(
          rows(reportOf({ "CVE-2030-1": both, "CVE-2030-2": both }), surface),
        ).toEqual([
          "    File: lib/libcrypto.so.3 (matched from CVE List, OSV)",
          "    File: lib/libssl.so.3 (matched from CVE List, OSV)",
          "    CVE-2030-1 | unrated",
          "    CVE-2030-2 | unrated",
        ]);
      });

    it("names on an advisory the publishers that differ from the file row", () => {
      const both = { CVE_LIST: paths, OSV: paths };
      expect(
        rows(
          reportOf({
            "CVE-2030-1": both,
            "CVE-2030-2": { OSV: paths },
            "CVE-2030-3": both,
          }),
          "cli",
        ),
      ).toEqual([
        "    File: lib/libcrypto.so.3 (matched from CVE List, OSV)",
        "    File: lib/libssl.so.3 (matched from CVE List, OSV)",
        "    CVE-2030-1 | unrated",
        "    CVE-2030-2 | unrated | matched from OSV",
        "    CVE-2030-3 | unrated",
      ]);
    });

    it("lists files under each advisory when publishers differ by file too", () => {
      expect(
        rows(
          reportOf({
            "CVE-2030-1": { CVE_LIST: paths, OSV: [paths[0]!] },
            "CVE-2030-2": { OSV: paths },
          }),
          "cli",
        ),
      ).toEqual([
        "    CVE-2030-1 | unrated",
        "      File: lib/libcrypto.so.3 (matched from CVE List, OSV)",
        "      File: lib/libssl.so.3 (matched from CVE List)",
        "    CVE-2030-2 | unrated",
        "      File: lib/libcrypto.so.3 (matched from OSV)",
        "      File: lib/libssl.so.3 (matched from OSV)",
      ]);
    });

    type Matches = Record<string, string[]>;

    /** Groups of one wheel, such as one for an optional feature. */
    const reportOfGroups = (all: readonly Matches[]): VulnerabilityReport => {
      const flags = ["OPTIONAL_FEATURE_APPLICABILITY", "BUILD_OPTIONS"];
      const [report, ...others] = all.map((matches, at) => {
        const own = reportOf({ [`CVE-2030-${at + 1}`]: matches });
        const extra = flags.slice(0, at);
        for (const group of own.security!.bundledAdvisoryGroups!)
          group.uncertaintyFlags = [...group.uncertaintyFlags, ...extra];
        for (const { evidence } of own.bundled!.vulnerabilities)
          for (const { bundledArtifact } of evidence!)
            bundledArtifact!.uncertaintyFlags = [
              ...bundledArtifact!.uncertaintyFlags,
              ...extra,
            ];
        return own;
      });
      for (const { security, bundled } of others) {
        report!.security!.bundledAdvisoryGroups!.push(
          ...security!.bundledAdvisoryGroups!,
        );
        report!.bundled!.vulnerabilities.push(...bundled!.vulnerabilities);
      }
      return report!;
    };

    const osv: Matches = { OSV: paths };
    const both: Matches = { CVE_LIST: paths, OSV: paths };
    const byFile: Matches = { CVE_LIST: [paths[0]!], OSV: paths };
    const pointerCases: [string, Matches[], string, string[]][] = [
      ["the same publishers", [osv, osv], " (listed above)", []],
      [
        "other publishers",
        [osv, both],
        " (listed above; matched from CVE List, OSV)",
        [],
      ],
      [
        "publishers that differ by file",
        [osv, byFile],
        "",
        [
          "    File: lib/libcrypto.so.3 (matched from CVE List, OSV)",
          "    File: lib/libssl.so.3 (matched from OSV)",
        ],
      ],
      [
        "no publisher",
        [osv, { "": paths }],
        "",
        ["    File: lib/libcrypto.so.3", "    File: lib/libssl.so.3"],
      ],
      [
        "a match for only one file",
        [osv, { OSV: [paths[0]!] }],
        "",
        [
          "    File: lib/libssl.so.3",
          "      File: lib/libcrypto.so.3 (matched from OSV)",
        ],
      ],
      [
        "a publisher for only the first file",
        [both, { OSV: [paths[0]!], "": [paths[1]!] }],
        "",
        [
          "    File: lib/libcrypto.so.3 (matched from OSV)",
          "    File: lib/libssl.so.3",
        ],
      ],
      [
        "a publisher for only the last file",
        [both, { "": [paths[0]!], OSV: [paths[1]!] }],
        "",
        [
          "    File: lib/libcrypto.so.3",
          "    File: lib/libssl.so.3 (matched from OSV)",
        ],
      ],
      // A pointer prints no row, so later groups compare with the first.
      [
        "other publishers in two later groups",
        [osv, both, both],
        " (listed above; matched from CVE List, OSV)",
        [],
      ],
      [
        "the first publishers again after a pointer",
        [osv, both, osv],
        " (listed above)",
        [],
      ],
      // The rows above differ from each other, so the pointer says which.
      [
        "rows above that differ from each other",
        [osv, byFile, osv],
        " (listed above; matched from OSV)",
        [],
      ],
    ];
    it.each(pointerCases)(
      "points to files that an earlier group listed, with %s",
      (_, all, pointer, files) => {
        for (const surface of ["cli", "mcp"] as const) {
          const lines = formatPackageVulnerabilitiesTerminal(
            reportOfGroups(all),
            { verbose: true, surface, terminalWidth: 240 },
          ).split("\n");
          const headers = lines.filter((line) =>
            line.startsWith("  OpenSSL 3.1.1 ("),
          );
          expect(headers).toHaveLength(all.length);
          const last = headers.at(-1)!;
          expect(last).toContain(`2 matching files${pointer} |`);
          expect(
            lines
              .slice(lines.indexOf(last))
              .filter((line) => line.includes("File:")),
          ).toEqual(files);
        }
      },
    );

    it("gives no publisher to an advisory that has none", () => {
      expect(
        rows(
          reportOf({
            "CVE-2030-1": { OSV: paths },
            "CVE-2030-2": { OSV: paths },
            "CVE-2030-3": { "": paths },
          }),
          "cli",
        ),
      ).toEqual([
        "    CVE-2030-1 | unrated",
        "      File: lib/libcrypto.so.3 (matched from OSV)",
        "      File: lib/libssl.so.3 (matched from OSV)",
        "    CVE-2030-2 | unrated",
        "      File: lib/libcrypto.so.3 (matched from OSV)",
        "      File: lib/libssl.so.3 (matched from OSV)",
        "    CVE-2030-3 | unrated",
        "      File: lib/libcrypto.so.3",
        "      File: lib/libssl.so.3",
      ]);
    });

    it("does not contradict the file rows with an advisory's publishers", () => {
      // Both publishers match libcrypto for each advisory, but not libssl.
      expect(
        rows(
          reportOf({
            "CVE-2030-1": { CVE_LIST: paths, OSV: paths },
            "CVE-2030-2": { CVE_LIST: [paths[0]!], OSV: paths },
          }),
          "cli",
        ),
      ).toEqual([
        "    File: lib/libcrypto.so.3 (matched from CVE List, OSV)",
        "    CVE-2030-1 | unrated",
        "      File: lib/libssl.so.3 (matched from CVE List, OSV)",
        "    CVE-2030-2 | unrated",
        "      File: lib/libssl.so.3 (matched from OSV)",
      ]);
    });

    it("prints a path once when publishers report different symbol counts", () => {
      const report = reportOf({
        "CVE-2030-1": { CVE_LIST: paths, OSV: paths },
        "CVE-2030-2": { CVE_LIST: paths, OSV: paths },
      });
      for (const { evidence } of report.bundled!.vulnerabilities)
        for (const { sourcePublisher, bundledArtifact } of evidence!)
          for (const member of bundledArtifact!.members)
            member.symbols =
              member.path !== paths[0]
                ? ["a"]
                : sourcePublisher === "OSV"
                  ? ["a", "b", "c"]
                  : ["a"];
      expect(rows(report, "cli")).toEqual([
        "    File: lib/libcrypto.so.3 (3 matching symbols from OSV; 1 matching symbol from CVE List)",
        "    File: lib/libssl.so.3 (1 matching symbol; matched from CVE List, OSV)",
        "    CVE-2030-1 | unrated",
        "    CVE-2030-2 | unrated",
      ]);
    });

    it("puts the platforms and publishers of a file in one parenthetical", () => {
      const report = reportOf({
        "CVE-2030-1": { CVE_LIST: paths, OSV: paths },
      });
      const [group] = report.security!.bundledAdvisoryGroups!;
      const [row] = report.bundled!.vulnerabilities;
      const arm = {
        platform: "linux-arm64",
        artifactDigest: "sha256:arm",
        artifactPath: "/arm.whl",
      };
      const file = "lib/libcrypto-arm.so.3";
      report.security!.bundledAdvisoryGroups!.push({
        ...group!,
        ...arm,
        memberPaths: [file, paths[1]!],
      });
      row!.evidence!.push(
        ...row!.evidence!.map((entry) => ({
          ...entry,
          bundledArtifact: {
            ...entry.bundledArtifact!,
            platform: arm.platform,
            artifactDigest: arm.artifactDigest,
            path: arm.artifactPath,
            members: entry.bundledArtifact!.members.map((member) =>
              member.path === paths[0] ? { ...member, path: file } : member,
            ),
          },
        })),
      );
      expect(rows(report, "cli")).toEqual([
        "    File: lib/libcrypto.so.3 (Linux x64; matched from CVE List, OSV)",
        "    File: lib/libssl.so.3 (matched from CVE List, OSV)",
        "    File: lib/libcrypto-arm.so.3 (linux-arm64; matched from CVE List, OSV)",
        "    CVE-2030-1 | unrated",
      ]);
    });

    it("keeps each platform's own match of a file that its build has on every platform", () => {
      const report = reportOf({ "CVE-2030-1": { OSV: [paths[0]!] } });
      const [group] = report.security!.bundledAdvisoryGroups!;
      const [row] = report.bundled!.vulnerabilities;
      const arm = {
        platform: "linux-arm64",
        artifactDigest: "sha256:arm",
        artifactPath: "/arm.whl",
      };
      group!.memberPaths = [paths[0]!];
      report.security!.bundledAdvisoryGroups!.push({
        ...group!,
        ...arm,
        memberPaths: [paths[1]!],
      });
      const [entry] = row!.evidence!;
      const [member] = entry!.bundledArtifact!.members;
      row!.evidence!.push({
        ...entry!,
        bundledArtifact: {
          ...entry!.bundledArtifact!,
          platform: arm.platform,
          artifactDigest: arm.artifactDigest,
          path: arm.artifactPath,
          members: [{ ...member!, path: paths[1]! }],
        },
      });
      report.security!.componentCoverage = [group!, arm].map(
        ({ platform }) => ({
          component: group!.component,
          componentVersion: group!.componentVersion,
          platform,
          unresolvedAdvisoryCount: 0,
          continuingAdvisoryCount: 0,
          reasons: [],
          distributionOrigins: [
            {
              evidenceKind: "VERIFIED_BUILD",
              distribution: "alpine",
              stream: "alpine:3.22",
              packageName: "libssl3",
              release: "3.5.7-r0",
              memberPaths: paths,
            },
          ],
        }),
      ) as never;
      expect(rows(report, "cli")).toEqual([
        "      File: lib/libcrypto.so.3 (Linux x64; matched from OSV)",
        "      File: lib/libssl.so.3 (Linux x64)",
        "      File: lib/libcrypto.so.3 (linux-arm64)",
        "      File: lib/libssl.so.3 (linux-arm64; matched from OSV)",
        "    CVE-2030-1 | unrated",
      ]);
    });

    it("describes an advisory once and points to it from other versions", () => {
      const ids = ["CVE-2030-1", "CVE-2030-2", "CVE-2030-3"];
      const report = reportOf(
        Object.fromEntries(
          [...ids, "CVE-2030-4"].map((id) => [id, { OSV: paths }]),
        ),
      );
      const [group] = report.security!.bundledAdvisoryGroups!;
      const advisories = report.bundled!.vulnerabilities;
      for (const row of advisories) row.summary = `What ${row.osvId} does`;
      const older = (version: string, platform: string, own: string[]) => {
        const at = { platform, artifactPath: `/${platform}.whl` };
        report.security!.bundledAdvisoryGroups!.push({
          ...group!,
          ...at,
          componentVersion: version,
          advisoryCount: own.length,
          componentAdvisories: group!.componentAdvisories.filter((row) =>
            own.includes(row.advisoryId),
          ),
          componentSeveritySummary: {
            ...group!.componentSeveritySummary!,
            unscored: own.length,
          },
        });
        for (const row of advisories.filter(({ osvId }) =>
          own.includes(osvId!),
        )) {
          const [entry] = row.evidence!;
          row.evidence!.push({
            ...entry!,
            bundledArtifact: {
              ...entry!.bundledArtifact!,
              platform,
              path: at.artifactPath,
              members: entry!.bundledArtifact!.members.map((member) => ({
                ...member,
                version,
              })),
            },
          });
        }
      };
      older("3.1.0", "linux-arm64", ids);
      older("3.0.0", "windows-x64", [...ids, "CVE-2030-4"]);
      const text = formatPackageVulnerabilitiesTerminal(report, {
        verbose: true,
        terminalWidth: 200,
      });
      for (const id of [...ids, "CVE-2030-4"])
        expect(text.split(`What ${id} does`)).toHaveLength(2);
      const section = (version: string) =>
        text
          .split("\n  OpenSSL ")
          .find((block) => block.startsWith(`${version} (`))
          ?.split("\n")
          .filter((line) => /^ {4,6}(Described|IDs|CVE-|What)/.test(line));
      expect(section("3.1.1")).toEqual(
        [...ids, "CVE-2030-4"].flatMap((id) => [
          `    ${id} | unrated`,
          `      What ${id} does`,
        ]),
      );
      expect(section("3.1.0")).toEqual([
        "    Described above:",
        "      IDs: CVE-2030-1, CVE-2030-2, CVE-2030-3",
      ]);
      expect(section("3.0.0")).toEqual([
        "    Described above: all 4 in the first row of OpenSSL 3.1.1.",
      ]);
    });

    it("names no publisher when the response has none", () => {
      expect(rows(reportOf({ "CVE-2030-1": { "": paths } }), "cli")).toEqual([
        "    File: lib/libcrypto.so.3",
        "    File: lib/libssl.so.3",
        "    CVE-2030-1 | unrated",
      ]);
    });

    it("keeps one JSON match per publisher, told apart by the field", () => {
      const payload = buildPackageVulnerabilitiesSuccessPayload(
        reportOf({ "CVE-2030-1": { CVE_LIST: paths, OSV: paths } }),
      );
      const members = paths.map((path) => ({ path, symbols: [] }));
      expect(JSON.stringify(payload)).toContain(
        JSON.stringify([
          { sourcePublisher: "CVE_LIST", members },
          { sourcePublisher: "OSV", members },
        ]),
      );
    });
  });

  it("keeps independent package and overlapping bundled counts separate", () => {
    const report = fixture();
    const security = report.security!;
    security.regularAffectedVulnerabilityCount = 1;
    const first = "package/native libraries/first\\build\\bin\\app\tfile";
    const proof = { matchBasis: "LINKED_CODE" as const, uncertaintyFlags: [] };
    const group = {
      component: "Go standard library",
      componentVersion: "1.22.10",
      platform: "linux-x64",
      artifactPath: "/example.tgz",
      artifactDigest: "sha512:example",
      ...proof,
      upstreamCommit: null,
      memberPaths: [first],
      advisoryCount: 1,
      componentAdvisories: [
        {
          advisoryId: "GHSA-package",
          severityScore: null,
          severityType: null,
          severityBand: "UNSCORED",
        },
      ],
      componentSeveritySummary: {
        highestScore: null,
        critical: 0,
        high: 0,
        medium: 0,
        low: 0,
        unscored: 1,
      },
    };
    security.bundledAdvisoryGroups = [
      group,
      {
        ...group,
        componentVersion: "1.23.5",
        memberPaths: ["package/bin/second"],
      },
    ];
    const regular = security.vulnerabilities![0]!;
    report.bundled = {
      vulnerabilities: [
        {
          ...regular,
          evidence: [
            {
              ...regular.evidence![0]!,
              kind: "BUNDLED_COMPONENT",
              relationship: "PACKAGE",
              sourceId: "GO-original",
              bundledArtifact: {
                path: group.artifactPath,
                sha512: "example",
                artifactDigest: group.artifactDigest,
                ...proof,
                component: group.component,
                platform: group.platform,
                members: [
                  {
                    path: first,
                    version: "1.22.10",
                    symbols: ["net/http.First"],
                    upstreamCommit: null,
                  },
                  {
                    path: "package/bin/second",
                    version: "1.23.5",
                    symbols: ["net/http.Second"],
                    upstreamCommit: null,
                  },
                ],
                replacement: null,
              },
            },
          ],
        },
      ],
    };
    report.related = undefined;

    const text = formatPackageVulnerabilitiesTerminal(report);
    expect(text).toContain(
      "1 advisory affects the package itself (1 high); 1 affects bundled components (1\nunrated).",
    );
    expect(text).toContain("GHSA-package");
    expect(text).toContain("Go standard library 1.22.10:");
    expect(text).toContain("Go standard library 1.23.5:");
    expect(text.match(/1 advisory, 1 unrated/g)).toHaveLength(2);
    expect(text).not.toContain("2 vulnerabilities");

    // Zero package findings say so only when the package was assessed.
    const claim = "none are known to affect the package itself";
    const bundledOnly = (
      changes: Partial<typeof security>,
      filter?: { minSeverity: "low" },
    ) =>
      formatPackageVulnerabilitiesTerminal(
        {
          ...report,
          security: {
            ...security,
            regularAffectedVulnerabilityCount: 0,
            ...changes,
          },
        },
        { filter },
      ).replace(/\s+/g, " ");
    expect(bundledOnly({})).toContain(
      `1 advisory affects bundled components (1 unrated); ${claim}.`,
    );
    for (const [status, limitation] of [
      ["UNSUPPORTED", "Vulnerability data unavailable for this package"],
      ["NOT_ASSESSED", "No concrete version assessed."],
    ] as const) {
      const output = bundledOnly({ assessmentStatus: status });
      expect(output).toContain(
        "1 advisory affects bundled components (1 unrated).",
      );
      expect(output).not.toContain(claim);
      expect(output).toContain(limitation);
    }
    expect(bundledOnly({}, { minSeverity: "low" })).not.toContain(claim);
    const unversioned = formatPackageVulnerabilitiesTerminal({
      ...report,
      package: { ...report.package, version: null },
      security: { ...security, regularAffectedVulnerabilityCount: 0 },
    } as typeof report);
    expect(unversioned).toContain("(no release selected)");
    expect(unversioned).not.toContain(claim);
    const verbose = formatPackageVulnerabilitiesTerminal(report, {
      verbose: true,
      terminalWidth: 40,
    });
    // Its files are those of the group, which lists them once.
    expect(verbose).toContain(
      "\n    File: package/native libraries/first\\\\build\\\\bin\\\\app\\tfile (1 matching symbol)\n    GHSA-package | unrated\n  ",
    );
    // The package's own row above has its title.
    expect(verbose.match(/Canonical package/g)).toHaveLength(1);
    // The next version of the library points back to the same text.
    expect(verbose).toContain(
      "    File: package/bin/second (1 matching symbol)\n    Described above:\n      IDs: GHSA-package\n",
    );
    const payload = buildPackageVulnerabilitiesSuccessPayload(report);
    expect(
      payload.bundledAdvisoryGroups?.map((row) =>
        "advisories" in row ? row.advisories?.[0]?.matches : undefined,
      ),
    ).toEqual([
      [
        {
          sourceId: "GO-original",
          members: [{ path: first, symbols: ["net/http.First"] }],
        },
      ],
      [
        {
          sourceId: "GO-original",
          members: [
            { path: "package/bin/second", symbols: ["net/http.Second"] },
          ],
        },
      ],
    ]);
  });
  it("states an incomplete check on an affected bundled row with its gap's reason", () => {
    const report = fixture();
    const security = report.security!;
    security.regularAffectedVulnerabilityCount = 1;
    const first = "package/native libraries/first\\build\\bin\\app\tfile";
    const proof = { matchBasis: "LINKED_CODE" as const, uncertaintyFlags: [] };
    const group = {
      component: "Go standard library",
      componentVersion: "1.22.10",
      platform: "linux-x64",
      artifactPath: "/example.tgz",
      artifactDigest: "sha512:example",
      ...proof,
      upstreamCommit: null,
      memberPaths: [first],
      advisoryCount: 1,
      componentAdvisories: [
        {
          advisoryId: "GHSA-package",
          severityScore: null,
          severityType: null,
          severityBand: "UNSCORED",
        },
      ],
      componentSeveritySummary: {
        highestScore: null,
        critical: 0,
        high: 0,
        medium: 0,
        low: 0,
        unscored: 1,
      },
    };
    security.bundledAdvisoryGroups = [
      group,
      {
        ...group,
        componentVersion: "1.23.5",
        memberPaths: ["package/bin/second"],
      },
    ];
    const regular = security.vulnerabilities![0]!;
    report.bundled = {
      vulnerabilities: [
        {
          ...regular,
          evidence: [
            {
              ...regular.evidence![0]!,
              kind: "BUNDLED_COMPONENT",
              relationship: "PACKAGE",
              sourceId: "GO-original",
              bundledArtifact: {
                path: group.artifactPath,
                sha512: "example",
                artifactDigest: group.artifactDigest,
                ...proof,
                component: group.component,
                platform: group.platform,
                members: [
                  {
                    path: first,
                    version: "1.22.10",
                    symbols: ["net/http.First"],
                    upstreamCommit: null,
                  },
                  {
                    path: "package/bin/second",
                    version: "1.23.5",
                    symbols: ["net/http.Second"],
                    upstreamCommit: null,
                  },
                ],
                replacement: null,
              },
            },
          ],
        },
      ],
    };
    report.related = undefined;
    const row = report.bundled.vulnerabilities[0]!;
    security.assessmentComplete = false;
    security.coverageGaps = [
      {
        check: "shipped_components",
        reason: "diverged_git_fix_boundary",
        message: "A Git scope for GHSA-package remains unresolved.",
        nextStep: "Check the publisher's affected releases.",
        progress: "STOPPED",
        advisoryId: "GHSA-package",
        advisoryIds: ["GHSA-package"],
        // The backend confirms it for this component: no undecided check.
        undecidedAdvisoryIds: [],
        component: group.component,
        componentVersion: group.componentVersion,
        platform: group.platform,
      },
    ];
    const render = () =>
      formatPackageVulnerabilitiesTerminal(report, {
        verbose: true,
        terminalWidth: 200,
      });
    // Settled: no open check anywhere.
    expect(render()).not.toContain("Check incomplete");
    expect(render()).not.toContain("remains unresolved");
    row.assessmentComplete = false;
    const text = render();
    // The gap is about 1.22.10 only; the 1.23.5 row with the same advisory
    // has no reason of its own.
    expect(
      text.match(
        /Check incomplete: A Git scope for GHSA-package remains unresolved\. Check the publisher's affected releases\./g,
      ),
    ).toHaveLength(1);
    expect(text.match(/ {6}Check incomplete\.\n/g)).toHaveLength(1);
    expect(text.indexOf("remains unresolved")).toBeLessThan(
      text.indexOf("1.23.5"),
    );
    // The reason sits on the row, not again among the coverage gaps.
    expect(text.match(/remains unresolved/g)).toHaveLength(1);
    // A gap for the same version on another platform explains neither row.
    security.coverageGaps = [
      { ...security.coverageGaps[0]!, platform: "linux-arm64" },
    ];
    expect(render()).not.toContain("Check incomplete:");
    // Every distinct applicable reason prints: both component gaps for
    // 1.22.10 and an unscoped package gap, each once.
    const scoped = {
      check: "shipped_components",
      reason: "diverged_git_fix_boundary",
      progress: "STOPPED",
      component: group.component,
      componentVersion: group.componentVersion,
      platform: group.platform,
    };
    security.coverageGaps = [
      {
        ...scoped,
        message: "Go advisories need release evidence.",
        nextStep: "Check the Go release notes.",
        advisoryCount: 2,
        advisoryIds: ["GHSA-other", "GHSA-package"],
        undecidedAdvisoryIds: ["GHSA-other"],
      },
      {
        ...scoped,
        message: "A Git scope for GHSA-package remains unresolved.",
        nextStep: "Check the publisher's affected releases.",
        advisoryId: "GHSA-package",
        advisoryIds: ["GHSA-package"],
        undecidedAdvisoryIds: [],
      },
      {
        ...scoped,
        message: "A Git scope for GHSA-package remains unresolved.",
        nextStep: "Check the publisher's affected releases.",
        advisoryId: "GHSA-package",
        advisoryIds: ["GHSA-package"],
        undecidedAdvisoryIds: [],
      },
      {
        check: "package_applicability",
        reason: "related_component_unproved",
        message: "The package release may not include the component.",
        nextStep: "Check the release contents.",
        progress: "STOPPED",
        advisoryId: "GHSA-package",
        advisoryIds: ["GHSA-package"],
        undecidedAdvisoryIds: ["GHSA-package"],
      },
    ];
    const reasons = render();
    const older = reasons.slice(0, reasons.indexOf("1.23.5"));
    const newer = reasons.slice(reasons.indexOf("1.23.5"));
    expect(older.match(/Check incomplete: .*/g)).toEqual([
      "Check incomplete: A Git scope for GHSA-package remains unresolved. Check the publisher's affected releases.",
      "Check incomplete: The package release may not include the component. Check the release contents.",
      "Check incomplete: Go advisories need release evidence. Check the Go release notes.",
    ]);
    expect(newer.match(/Check incomplete: .*/g)).toEqual([
      "Check incomplete: The package release may not include the component. Check the release contents.",
    ]);
    security.coverageGaps = [];
    expect(render()).toContain("      Check incomplete.");
    // A grouped gap whose advisories are all affected is left out of the
    // undecided checks but still explains the incomplete row.
    security.coverageGaps = [
      {
        check: "shipped_components",
        reason: "diverged_git_fix_boundary",
        message: "Go advisories need release evidence.",
        nextStep: "Check the Go release notes.",
        progress: "STOPPED",
        advisoryCount: 1,
        advisoryIds: ["GHSA-package"],
        undecidedAdvisoryIds: [],
      },
    ];
    for (const surface of ["cli", "mcp"] as const) {
      const grouped = formatPackageVulnerabilitiesTerminal(report, {
        verbose: true,
        terminalWidth: 200,
        surface,
      });
      expect(
        grouped.match(
          /Check incomplete: Go advisories need release evidence\. Check the Go release notes\./g,
        ),
        surface,
      ).toHaveLength(1);
      expect(grouped.match(/need release evidence/g), surface).toHaveLength(1);
      expect(grouped, surface).not.toContain("      Check incomplete.\n");
    }
  });
  it("keeps every gap and its undecided IDs, including a null list, in JSON", () => {
    const report = fixture();
    const base = {
      check: "release_source",
      reason: "disputed_release",
      message: "Advisories dispute this release.",
      nextStep: "Check the release notes.",
    };
    const gaps = [
      { ...base, undecidedAdvisoryIds: null },
      {
        ...base,
        advisoryCount: 2,
        advisoryIds: ["A-1", "A-2"],
        undecidedAdvisoryIds: [],
      },
      {
        ...base,
        advisoryCount: 2,
        advisoryIds: ["A-1", "A-2"],
        undecidedAdvisoryIds: ["A-2"],
      },
    ];
    report.security!.coverageGaps = gaps;
    for (const verbose of [false, true]) {
      const json = JSON.parse(
        JSON.stringify(
          buildPackageVulnerabilitiesSuccessPayload(report, { verbose }),
        ),
      );
      expect(json.summary.coverageGaps).toEqual(gaps);
    }
  });
  it("groups upstream outcomes across artifacts and keeps dates, gaps and package checks distinct", async () => {
    const report = fixture();
    const security = report.security!;
    const release = {
      component: "SQLite",
      advisoryIds: ["CVE-a"],
      newestRelease: "3.55.0",
      fixedRelease: null,
      checkedAt: "2026-12-15T20:01:00Z",
    };
    const group = {
      component: "SQLite",
      componentVersion: "3.51.0",
      platform: "linux-x64",
      artifactPath: "a.whl",
      matchBasis: "VERIFIED_NATIVE_IDENTITY",
      uncertaintyFlags: [],
      upstreamCommit: null,
      advisoryCount: 1,
      componentAdvisories: [{ advisoryId: "CVE-a", severityScore: null }],
      componentSeveritySummary: {
        highestScore: null,
        high: 0,
        critical: 0,
        low: 0,
        medium: 0,
        unscored: 1,
      },
    };
    security.bundledAdvisoryGroups = [
      group,
      {
        ...group,
        artifactPath: "b.whl",
        componentAdvisories: [{ advisoryId: "CVE-b", severityScore: null }],
      },
    ];
    const gap = {
      message: "Tags unavailable.",
      nextStep: "Retry.",
      advisoryId: "CVE-b",
      advisoryCount: null,
      sampleAdvisoryIds: null,
      retryAt: null,
    };
    security.bundledUpgradeGuidance = {
      candidates: [],
      status: "CHECKS_IN_PROGRESS",
      upstreamReleases: [
        release,
        { ...release, advisoryIds: ["CVE-c", "CVE-a"] },
      ],
      coverageGaps: [
        gap,
        {
          ...gap,
          advisoryId: null,
          message: "Catalog unavailable.",
          retryAt: "2026-12-16T01:00:00Z",
        },
      ],
    };
    const render = (terminalWidth: number, verbose = false) =>
      formatPackageVulnerabilitiesTerminal(report, {
        terminalWidth,
        verbose,
      }).replace(/\s+/g, " ");
    for (const width of [40, 80]) {
      const text = render(width);
      expect(text).toContain("Upstream: 1 not fixed through 3.55.0, 1 unknown");
      expect(text).toContain("IDs: CVE-a, CVE-b");
      expect(text).not.toContain("CVE-c");
      expect(text).not.toContain("Tags unavailable");
      expect(text).not.toContain("Catalog unavailable");

      expect(text).toContain(
        "GitHits has not finished checking newer package releases for these fixes.",
      );
      expect(text.match(/CVE-[ab]/g)).toEqual(["CVE-a", "CVE-b"]);
      const verbose = render(width, true);
      expect(verbose).toContain(
        "Not determined: CVE-b. Tags unavailable. Retry.",
      );
      expect(verbose).toContain(
        "Incomplete check: Catalog unavailable. Retry. Scheduled retry: 2026-12-16T01:00:00Z.",
      );
    }
    for (const [reason, message] of [
      [
        "artifact_reader_refresh_pending",
        "GitHits still needs to recheck the files shipped in this package version.",
      ],
      [
        "upgrade_catalog_unavailable",
        "GitHits could not check which newer versions of this package are available.",
      ],
    ] as const) {
      security.bundledUpgradeGuidance.coverageGaps = [
        { ...gap, advisoryId: null, reason },
      ];
      const compact = render(40);
      // Said once, in the opening.
      expect(compact.split(message)).toHaveLength(2);
      expect(compact).not.toContain("Upstream fix unknown");
      expect(compact).not.toContain("has not finished");
      expect(compact).not.toContain("Retry.");
      expect(render(80, true)).toContain("Tags unavailable. Retry.");
      expect(render(80, true)).not.toContain("has not finished");
      // A batch opens with the same reason, compact and verbose.
      const service = createMockPackageIntelligenceService({
        packageVulnerabilitiesBatch: async () => [
          {
            assessment: {
              version: "1",
              assessmentStatus: "affected",
              assessmentComplete: false,
              assessmentReasons: [],
              coverageGaps: [],
              affectedVulnerabilityCount: 0,
              unknownVulnerabilityCount: 0,
              upgradePaths: [],
              findings: [],
              bundledAdvisoryGroups: [
                {
                  component: "SQLite",
                  componentVersion: "3.51.0",
                  platform: "linux-x64",
                  uncertaintyFlags: [],
                  advisoryIds: ["CVE-a"],
                  componentSeveritySummary: { highestScore: null },
                },
              ],
              bundledUpgradeGuidance: {
                status: "CHECKS_IN_PROGRESS",
                candidates: [],
                coverageGaps: [
                  {
                    reason,
                    message: "Tags unavailable.",
                    nextStep: "Retry.",
                    retryAt: null,
                    advisoryId: null,
                  },
                ],
              },
            },
          },
        ],
      });
      for (const verbose of [false, true]) {
        const { output } = await renderVulnerabilityBatch(
          service,
          prepareVulnerabilityBatch(["npm:example@1"], { verbose }),
          { surface: "cli", width: 200 },
        );
        expect(output.split(message)).toHaveLength(2);
        expect(output).not.toContain("has not finished");
        expect(output.includes("Tags unavailable. Retry.")).toBe(verbose);
      }
    }
    const ids = ["CVE-a", "CVE-c", "CVE-d", "CVE-e", "CVE-f", "CVE-other"];
    const first = {
      ...group,
      advisoryCount: ids.length,
      componentAdvisories: ids.map((advisoryId) => ({
        advisoryId,
        severityScore: null,
      })),
      componentSeveritySummary: {
        ...group.componentSeveritySummary,
        unscored: ids.length,
      },
    };
    const second = {
      ...first,
      platform: "macOS arm64",
      artifactPath: "mac.whl",
      componentAdvisories: [...first.componentAdvisories].reverse(),
    };
    const guidance = security.bundledUpgradeGuidance;
    guidance.upstreamReleases = [
      { ...release, advisoryIds: ids.slice(0, 4) },
      { ...release, advisoryIds: ["CVE-f"], fixedRelease: "3.54.1" },
    ];
    guidance.coverageGaps = [];
    security.bundledAdvisoryGroups = [
      first,
      second,
      {
        ...group,
        componentVersion: "3.50.0",
        componentAdvisories: [{ advisoryId: "CVE-f", severityScore: null }],
      },
    ];
    const merged = render(80);
    expect(merged).toContain("SQLite 3.51.0: 6 advisories");
    expect(merged).toContain(
      "Upstream: 1 fixed in 3.54.1, 4 not fixed through 3.55.0, 1 unknown",
    );
    const all = "IDs: CVE-a, CVE-c, CVE-d, CVE-e, CVE-f, CVE-other";
    expect(merged).toContain(all);
    for (const terminalWidth of [40, 50, 51, 52, 53, 54, 80]) {
      const raw = formatPackageVulnerabilitiesTerminal(report, {
        terminalWidth,
      });
      // Every ID stays whole when the list wraps.
      expect(raw.replace(/\s+/g, " ")).toContain(all);
      expect(raw).not.toMatch(/CVE-\s/);
    }
    const older = merged.split("SQLite 3.50.0")[1];
    expect(older).toContain("Upstream: 1 fixed in 3.54.1");
    expect(older).not.toContain("CVE-a");
    expect(older).not.toContain("CVE-other");
    // Neither the producer's release order nor the advisory ranking sets status order.
    const original = guidance.upstreamReleases;
    guidance.upstreamReleases = [
      { ...release, advisoryIds: ["CVE-a"], fixedRelease: "3.10.0" },
      { ...release, advisoryIds: ["CVE-d"], fixedRelease: "3.9.0" },
      { ...release, advisoryIds: ["CVE-f"] },
    ];
    guidance.coverageGaps = [{ ...gap, advisoryId: "CVE-c" }];
    for (const width of [40, 80]) {
      expect(render(width)).toContain(
        "1 fixed in 3.9.0, 1 in 3.10.0, 1 not fixed through 3.55.0, 3 unknown",
      );
    }
    guidance.upstreamReleases.push({
      ...release,
      advisoryIds: ["CVE-a"],
      fixedRelease: "3.9.0",
    });
    expect(render(80)).toContain("1 with differing results");
    expect(render(80).match(/CVE-a\b/g)).toHaveLength(1);
    guidance.upstreamReleases.push({ ...release, advisoryIds: ["CVE-d"] });
    for (const width of [40, 80]) {
      expect(render(width)).toContain(
        "1 not fixed through 3.55.0, 2 with differing results, 3 unknown",
      );
    }
    guidance.coverageGaps = [{ ...gap, advisoryId: "CVE-a" }];
    expect(render(80)).toContain(
      "2 with differing results, 3 unknown (incomplete check)",
    );
    const scored = {
      ...second,
      componentAdvisories: second.componentAdvisories.map((row) => ({
        ...row,
        severityScore: row.advisoryId === "CVE-f" ? 8 : null,
      })),
    };
    security.bundledAdvisoryGroups = [first, scored];
    const distinct = render(80);
    expect(distinct).toContain("SQLite 3.51.0: 6 advisories");
    expect(distinct).toContain("1 high, 5 unrated");
    expect(distinct).toContain(
      "IDs: CVE-f, CVE-a, CVE-c, CVE-d, CVE-e, CVE-other",
    );
    security.bundledAdvisoryGroups = [first, second];
    guidance.upstreamReleases = original;
    guidance.coverageGaps = [];
    guidance.upstreamReleases[1]!.checkedAt = "2026-12-16T00:01:00Z";
    const mixed = render(40, true);
    expect(mixed).toContain("checked 2026-12-15");
    expect(mixed).toContain("checked 2026-12-16");
    security.bundledAdvisoryGroups.push({ ...group, component: "Other" });
    const grouped = {
      ...gap,
      advisoryId: null,
      advisoryCount: 2,
      sampleAdvisoryIds: ["CVE-a", "CVE-other"],
      message:
        "2 unresolved advisories (CVE-a, CVE-other). SQLite tags unavailable.",
    };
    guidance.coverageGaps = [grouped];
    expect(render(80)).toContain("1 unknown");
    const complete = render(80, true);
    expect(complete).toContain("Incomplete check: 2 unresolved advisories");
    expect(complete.indexOf(grouped.message)).toBeLessThan(
      complete.indexOf("Other 3.51.0"),
    );
    grouped.advisoryCount = 4;
    grouped.message = "4 unresolved advisories (including CVE-a, CVE-other).";
    const truncated = render(80, true);
    expect(truncated.indexOf(grouped.message)).toBeGreaterThan(
      truncated.indexOf("Other 3.51.0"),
    );
    expect(render(80)).toContain("1 unknown");
    grouped.sampleAdvisoryIds = ["CVE-a"];
    expect(render(80)).toContain(
      "4 not fixed through 3.55.0, 1 unknown (incomplete check)",
    );
    const savedReleases = guidance.upstreamReleases;
    guidance.upstreamReleases = [
      { ...release, advisoryIds: ids, fixedRelease: "3.55.1" },
    ];
    for (const sample of [["CVE-a"], ids.slice(0, 3)]) {
      grouped.sampleAdvisoryIds = sample;
      expect(render(80)).toContain(
        "Upstream: 6 fixed in 3.55.1 (incomplete check)",
      );
    }
    guidance.upstreamReleases = savedReleases;
    // The sample is shorter than the gap. Every ID lacking a result still
    // needs a status in each group where it occurs.
    grouped.sampleAdvisoryIds = ["CVE-c", "CVE-d", "CVE-e"];
    grouped.advisoryCount = 5;
    guidance.upstreamReleases = [{ ...release, advisoryIds: ["CVE-a"] }];
    const previousGroups = security.bundledAdvisoryGroups;
    const overlapping = {
      ...first,
      advisoryCount: 4,
      uncertaintyFlags: ["OPTIONAL_FEATURE_APPLICABILITY"],
      componentSeveritySummary: {
        ...first.componentSeveritySummary,
        unscored: 4,
      },
      componentAdvisories: first.componentAdvisories.slice(0, 4),
    };
    security.bundledAdvisoryGroups = [first, overlapping];
    for (const width of [40, 80]) {
      const output = render(width);
      expect(
        output
          .replace(/\s+/g, " ")
          .match(/IDs: CVE-a, CVE-c, CVE-d, CVE-e, CVE-f, CVE-other/g),
      ).toHaveLength(1);
      expect(output).toContain("1 not fixed through 3.55.0, 5 unknown");
      expect(output).not.toContain("optional feature");
    }
    security.bundledAdvisoryGroups = previousGroups;
    guidance.upstreamReleases = [];
    guidance.coverageGaps = [];
    const noChecks = render(80);
    expect(noChecks.match(/IDs:/g)).toHaveLength(2);
    expect(noChecks).not.toContain("Upstream SQLite");
    expect(noChecks).toContain("SQLite 3.51.0: 6 advisories");
  });
  it("shows verified vcpkg source guidance only for the Related row carrying proof", () => {
    const report = fixture();
    report.package = { registry: "VCPKG", name: "curl", version: "8.19.0#0" };
    const proof = {
      version: "8.20.0#0",
      candidateSourceSha: "b".repeat(40),
      fixSha: "c".repeat(40),
    };
    const related = report.related!;
    const row = related.vulnerabilities[0]!;
    related.vulnerabilities.push({ ...row, osvId: "CVE-without-proof" });
    related.totalCount++;
    report.security!.vulnerabilities![0]!.fixedInVersions = ["8.19.0#1"];
    const baseline = buildPackageVulnerabilitiesSuccessPayload(report);
    row.verifiedSourceFix = proof;

    for (const surface of ["cli", "mcp"] as const) {
      const compact = formatPackageVulnerabilitiesTerminal(report, { surface });
      const guidance = "Upstream fix verified in vcpkg source: 8.20.0#0";
      expect(compact).toContain(
        "Related vulnerabilities (package applicability unproved)",
      );
      expect(compact).toMatch(/fixed in\s+8\.19\.0#1/);
      const lines = compact.split("\n");
      expect(lines.filter((line) => line.includes(guidance))).toHaveLength(1);
      const rowIndex = lines.findIndex((line) => line.includes("CVE-related"));
      expect(lines[rowIndex + 2]?.trim()).toBe(guidance);
      expect(compact).toContain("CVE-without-proof");
      expect(compact).not.toContain(proof.candidateSourceSha);
      expect(compact).not.toContain(proof.fixSha);

      const verbose = formatPackageVulnerabilitiesTerminal(report, {
        surface,
        verbose: true,
      });
      expect(verbose).toContain(guidance);
      expect(verbose).toMatch(
        new RegExp(`source SHA\\s+${proof.candidateSourceSha}`),
      );
      expect(verbose).toMatch(new RegExp(`fix SHA\\s+${proof.fixSha}`));
      const verboseLines = verbose.split("\n");
      const source = verboseLines.find((line) => line.includes("source SHA"));
      const fix = verboseLines.find((line) => line.includes("fix SHA"));
      const nativeFix = verboseLines.find((line) => line.includes("fixed in"));
      const valueColumn = nativeFix?.indexOf("8.19.0#1");
      expect(source?.indexOf(proof.candidateSourceSha)).toBe(valueColumn);
      expect(fix?.indexOf(proof.fixSha)).toBe(valueColumn);
    }

    expect(buildPackageVulnerabilitiesSuccessPayload(report)).toEqual({
      ...baseline,
      related: {
        totalCount: 2,
        advisories: [
          { ...baseline.related!.advisories[0], verifiedSourceFix: proof },
          baseline.related!.advisories[1]!,
        ],
      },
    });
  });
  it("offers full reports when only Related rows are returned", () => {
    const report = fixture();
    report.security!.vulnerabilities = [];
    report.security!.affectedVulnerabilityCount = 0;
    report.security!.allVulnerabilityCount = 0;
    report.security!.currentVersionAffected = false;
    const cli = formatPackageVulnerabilitiesTerminal(report, {
      surface: "cli",
    });
    const mcp = formatPackageVulnerabilitiesTerminal(report, {
      surface: "mcp",
    });
    expect(cli).toContain("Use --details for full advisory texts.");
    expect(mcp).toContain("Use details=true for full advisory texts.");
  });
  it("keeps backend canonical identity/severity and evidence relationships lossless without client alias union", () => {
    const r = fixture();
    r.related!.vulnerabilities[0]!.aliases = ["GHSA-package"];
    const json = buildPackageVulnerabilitiesSuccessPayload(r);
    expect(json.summary.total).toBe(1);
    expect(json.advisories).toHaveLength(1);
    expect(json.advisories?.[0]?.severity).toBe(7.5);
    expect(json.related?.advisories[0]?.severity).toBe(9.8);
    expect(json.advisories?.[0]?.evidence).toEqual(
      r.security!.vulnerabilities![0]!.evidence,
    );
    expect(json.related?.advisories[0]?.assessmentStatus).toBe("NOT_ASSESSED");
    expect(json.upgradePaths).toEqual(["2"]);
  });
  it.each(["AFFECTED", "UNKNOWN"])(
    "explains incomplete coverage without weakening the %s verdict or repeating reasons",
    (status) => {
      const r = fixture();
      const row = r.security!.vulnerabilities![0]!;
      row.assessmentStatus = status;
      row.affectsInspectedVersion = status === "AFFECTED";
      row.assessmentReasons = ["INVALID_RANGE"];
      row.assessmentComplete = false;
      r.related = { totalCount: 0, vulnerabilities: [] };
      for (const verbose of [false, true]) {
        const text = formatPackageVulnerabilitiesTerminal(r, { verbose });
        expect(text).toContain("Advisory range could not be evaluated");
        expect(text).toContain(
          status === "AFFECTED" ? "[affects this version]" : "[unknown]",
        );
        expect(text).not.toContain("Assessment incomplete.");
        expect(text).not.toContain("    reason");
      }
      expect(
        buildPackageVulnerabilitiesSuccessPayload(r).advisories?.[0]
          ?.assessmentReasons,
      ).toEqual(["INVALID_RANGE"]);
    },
  );
  it("groups readable provenance after advisory details while JSON keeps exact fields", () => {
    const r = fixture();
    const evidence = r.security!.vulnerabilities![0]!.evidence![0]!;
    evidence.evaluatedAt = "2026-11-10T12:00:00Z";
    evidence.checkedAt = "2026-11-11T12:00:00Z";
    evidence.sourceStale = true;
    evidence.complete = false;
    evidence.reasons = ["SOURCE_INCOMPLETE"];
    const compact = formatPackageVulnerabilitiesTerminal(r);
    const verbose = formatPackageVulnerabilitiesTerminal(r, {
      verbose: true,
      terminalWidth: 100,
    });
    expect(compact).not.toContain("Evidence:");
    for (const text of [
      "Evidence: repository commit | related | CVE-original | affected; incomplete",
      "Repository: https://github.com/example/mono @aaaaaaaaaaaa (release)",
      "Reason: Some advisory results could not be determined",
      "Evaluated: 2026-11-10 12:00Z",
      "Checked: 2026-11-11 12:00Z; source stale.",
      "Source content changed since assessment.",
    ])
      expect(verbose).toContain(text);
    expect(verbose.indexOf("severity")).toBeLessThan(
      verbose.indexOf("Evidence:"),
    );
    expect(verbose).not.toMatch(
      /digest-current|digest-assessed|1790000000123456789|affectedEntryIndices|REPOSITORY_COMMIT|RELATED|\[package applicability unproved\]/,
    );
    expect(
      buildPackageVulnerabilitiesSuccessPayload(r).advisories?.[0]
        ?.evidence?.[0],
    ).toEqual(evidence);
    const narrow = formatPackageVulnerabilitiesTerminal(r, {
      verbose: true,
      terminalWidth: 60,
    });
    for (const line of narrow.split("\n").filter((line) => /^ {4,}/.test(line)))
      expect(line.length).toBeLessThanOrEqual(60);
  });
  it("does not infer freshness or a content change from null evidence", () => {
    const r = fixture();
    const evidence = r.security!.vulnerabilities![0]!.evidence![0]!;
    evidence.contentDigest = null;
    evidence.assessmentStatus = "NON_AFFECTING";
    const verbose = formatPackageVulnerabilitiesTerminal(r, { verbose: true });
    expect(verbose).toContain("CVE-original | non-affecting");
    expect(verbose).toContain("[affects this version]");
    expect(verbose).not.toMatch(/Source check:|Evaluated:|Checked:/);
    expect(verbose).not.toContain("Source content changed since assessment.");
    expect(
      buildPackageVulnerabilitiesSuccessPayload(r).advisories?.[0]
        ?.evidence?.[0]?.sourceStale,
    ).toBeNull();
  });
  it("prints evidence rows that differ only in unprinted fields once", () => {
    const r = fixture();
    const row = r.security!.vulnerabilities![0]!;
    const base = row.evidence![0]!;
    const packageCheck = {
      ...base,
      kind: "PACKAGE_VERSION",
      relationship: "PACKAGE",
      sourceId: "GHSA-package",
      assessmentStatus: "NON_AFFECTING",
      complete: true,
      reasons: [],
      repositoryUrl: null,
      commitSha: null,
      proofKind: null,
      evaluatedAt: null,
      checkedAt: null,
      sourceStale: null,
      contentDigest: null,
      assessedContentDigest: null,
    };
    // Two source records for one advisory: only modification time and digest differ.
    row.evidence = [
      { ...packageCheck, sourceModifiedNs: "1", contentDigest: "a" },
      { ...packageCheck, sourceModifiedNs: "2" },
    ];
    const verbose = formatPackageVulnerabilitiesTerminal(r, { verbose: true });
    expect(
      verbose.split(
        "Evidence: package version | package | GHSA-package | non-affecting",
      ),
    ).toHaveLength(2);
    expect(
      buildPackageVulnerabilitiesSuccessPayload(r).advisories?.[0]?.evidence,
    ).toEqual(row.evidence);
  });
  it("prints a repository check shared by verbose evidence once, with minute timestamps", () => {
    const r = fixture();
    const row = r.security!.vulnerabilities![0]!;
    const base = row.evidence![0]!;
    const shared = {
      ...base,
      complete: true,
      reasons: [],
      checkedAt: "2026-12-23T12:18:01Z",
      sourceStale: false,
      contentDigest: null,
    };
    row.evidence = [
      {
        ...shared,
        sourceId: "CVE-one",
        evaluatedAt: "2026-12-22T14:33:12.997226Z",
      },
      {
        ...shared,
        sourceId: "CVE-two",
        evaluatedAt: "2026-12-16T19:33:35.004382Z",
      },
      {
        ...shared,
        sourceId: "CVE-three",
        repositoryUrl: "https://github.com/example/other",
      },
    ];
    r.related = { totalCount: 0, vulnerabilities: [] };
    const verbose = formatPackageVulnerabilitiesTerminal(r, {
      verbose: true,
      terminalWidth: 100,
    });
    const lines = verbose.split("\n");
    const head = lines.indexOf("Repository check referenced below:");
    expect(lines.slice(head + 1, head + 4)).toEqual([
      "  Repository: https://github.com/example/mono @aaaaaaaaaaaa (release)",
      "  Checked: 2026-12-23 12:18Z; source current.",
      "  Evaluated: 2026-12-22 14:33Z",
    ]);
    expect(head).toBeLessThan(
      lines.findIndex((l) => l.includes("GHSA-package")),
    );
    expect(verbose.split("github.com/example/mono")).toHaveLength(2);
    // A row names its time only when it is not the one above.
    const at = (id: string) =>
      lines.findIndex((line) => line.includes(`| ${id} |`));
    expect(lines[at("CVE-one")]).toEndWith("| repository check above");
    expect(lines[at("CVE-one") + 1]).toBe(lines[at("CVE-two")]);
    expect(lines[at("CVE-two")]).toEndWith("| repository check above");
    expect(lines[at("CVE-two") + 1]).toBe("      Evaluated: 2026-12-16 19:33Z");
    // A finding with another repository keeps its own context.
    expect(verbose).toContain(
      "      Repository: https://github.com/example/other @aaaaaaaaaaaa (release)",
    );
    expect(verbose).not.toMatch(/\d\d:\d\d:\d\d|\.\d{6}Z/);
  });
  it("keeps evidence rows distinct when only one shares the hoisted repository check", () => {
    const r = fixture();
    const row = r.security!.vulnerabilities![0]!;
    const shared = {
      ...row.evidence![0]!,
      complete: true,
      reasons: [],
      checkedAt: "2026-12-23T12:18:01Z",
      sourceStale: false,
      contentDigest: null,
      evaluatedAt: null,
    };
    const contextless = {
      ...shared,
      repositoryUrl: null,
      commitSha: null,
      checkedAt: null,
      sourceStale: null,
    };
    row.evidence = [
      { ...shared, sourceId: "CVE-one" },
      { ...shared, sourceId: "CVE-two" },
      { ...contextless, sourceId: "CVE-two" },
    ];
    r.related = { totalCount: 0, vulnerabilities: [] };
    const lines = formatPackageVulnerabilitiesTerminal(r, {
      verbose: true,
      terminalWidth: 100,
    }).split("\n");
    const rows = lines.flatMap((line, index) =>
      line.includes("| CVE-two |") ? [index] : [],
    );
    expect(rows).toHaveLength(2);
    // Only the row that shares the check points back to it.
    expect(lines[rows[0]!]).toEndWith("| repository check above");
    expect(lines[rows[1]!]).not.toContain("check above");
  });
  it("does not claim a completed clean result when coverage is incomplete or paging churned", () => {
    const r = fixture();
    Object.assign(r.security!, {
      assessmentStatus: "NON_AFFECTING",
      currentVersionAffected: false,
      affectedVulnerabilityCount: 0,
      vulnerabilities: [],
    });
    r.paginationComplete = false;
    const text = formatPackageVulnerabilitiesTerminal(r);
    expect(text).toContain("No advisories are confirmed");
    expect(text).toContain("pagination");
    expect(text).toContain("Related vulnerabilities");
    expect(text).not.toContain("No known direct vulnerabilities");
  });
});

it.each(["affected", "unknown"] as const)(
  "shows the specific Related advisory with PACKAGE scope %s instead of a global coverage warning",
  (scope) => {
    const report = fixture();
    Object.assign(report.security!, {
      affectedVulnerabilityCount: 0,
      currentVersionAffected: false,
      assessmentStatus: "NON_AFFECTING",
      vulnerabilities: [],
      upgradePaths: [],
    });
    const text = formatPackageVulnerabilitiesTerminal(report, {
      filter: { advisoryScope: scope },
    });
    expect(text).toContain(
      "No advisories are confirmed to affect this version.",
    );
    expect(text).toContain(
      "Related vulnerabilities (package applicability unproved)",
    );
    expect(text).toContain("CVE-related");
    expect(text).toContain("Other component's confirmed advisory");
    expect(text).not.toMatch(
      /Coverage:|coverage is incomplete|retry|wait|Upgrade to/,
    );
    expect(
      buildPackageVulnerabilitiesSuccessPayload(report).summary.total,
    ).toBe(0);
  },
);

it.each(["cli", "mcp"] as const)(
  "keeps the backend resolved result beside contradictory raw provenance in %s",
  (surface) => {
    const report = fixture();
    const row = report.security!.vulnerabilities![0]!;
    row.osvId = "GHSA-fixed";
    row.aliases = ["CVE-broader"];
    row.assessmentStatus = "NON_AFFECTING";
    row.affectsInspectedVersion = false;
    row.assessmentComplete = true;
    row.assessmentReasons = [];
    const source = structuredClone(row.evidence![0]!);
    source.sourceId = "CVE-broader";
    source.contentDigest = "same";
    source.assessedContentDigest = "same";
    row.evidence = [
      {
        ...source,
        kind: "PACKAGE_VERSION",
        relationship: "PACKAGE",
        sourceId: "GHSA-fixed",
        assessmentStatus: "NON_AFFECTING",
      },
      source,
    ];
    report.related = { totalCount: 0, vulnerabilities: [] };
    Object.assign(report.security!, {
      affectedVulnerabilityCount: 0,
      nonAffectingVulnerabilityCount: 1,
      allVulnerabilityCount: 1,
      currentVersionAffected: false,
      assessmentStatus: "NON_AFFECTING",
      assessmentComplete: true,
      assessmentReasons: [],
      upgradePaths: [],
    });
    const before = structuredClone(row.evidence);
    for (const verbose of [false, true]) {
      const text = formatPackageVulnerabilitiesTerminal(report, {
        surface,
        verbose,
        filter: { advisoryScope: "all" },
      });
      expect(text).toContain("No known advisories affect this version");
      expect(text).toContain("GHSA-fixed");
      expect(text).not.toMatch(
        /Coverage|Review|package applicability|--scope all --verbose|Some advisory/,
      );
      if (verbose) {
        const flat = text.replace(/\s+/g, " ");
        expect(flat).toContain(
          "Evidence: package version | package | GHSA-fixed | non-affecting",
        );
        expect(flat).toContain(
          "Evidence: repository commit | related | CVE-broader | affected",
        );
      }
    }
    const payload = buildPackageVulnerabilitiesSuccessPayload(report);
    expect(payload.summary.total).toBe(0);
    expect(payload.summary.assessmentComplete).toBe(true);
    expect(payload.summary.assessmentReasons).toEqual([]);
    expect(payload.advisories?.[0]?.evidence).toEqual(before);
  },
);

it("shows upstream unknowns apart from package counts including zero affected", () => {
  const report = fixture();
  report.package.registry = "VCPKG";
  const security = report.security!;
  security.upstreamAdvisories = {
    truncated: true,
    entries: [
      {
        osvId: "CVE-example",
        ghsaId: "GHSA-example",
        sourceUrl: "https://example.org/advisory",
        summary: "Optional component",
        descriptionExcerpt: null,
        descriptionTruncated: false,
        repositoryUrl: "https://example.org/project",
        commitSha: "a".repeat(40),
        commitStatus: "UNKNOWN",
        complete: false,
        components: [
          {
            name: "codec",
            ecosystem: null,
            vulnerableVersionRange: null,
            patchedVersions: null,
          },
        ],
      },
    ],
  };
  for (const count of [1, 0]) {
    security.affectedVulnerabilityCount = count;
    if (!count) security.vulnerabilities = [];
    const payload = buildPackageVulnerabilitiesSuccessPayload(report, {
      compactJson: true,
    });
    expect(payload.summary.total).toBe(count);
    expect(payload.upstreamAdvisories).toEqual(security.upstreamAdvisories);
    const text = formatPackageVulnerabilitiesTerminal(report);
    expect(text).toContain("Git commit: unknown (incomplete)");
    expect(text).toContain(
      "codec | affected: unknown | source patches: not reported",
    );
    expect(text).toContain("Upstream advisory list truncated");
  }
  Object.assign(security, {
    assessmentStatus: "UNKNOWN",
    currentVersionAffected: false,
    allVulnerabilityCount: 0,
  });
  report.related = undefined;
  const filtered = formatPackageVulnerabilitiesTerminal(report, {
    filter: { minSeverity: "high" },
  }).replace(/\s+/g, " ");
  expect(filtered).toContain(
    "Port assessment incomplete. Check upstream evidence against your build.",
  );
  expect(filtered).toContain(
    "No affected finding matches the severity filter.",
  );
  security.upstreamAdvisories = null;
  expect(formatPackageVulnerabilitiesTerminal(report)).toContain(
    "Upstream advisory evidence unavailable",
  );
  expect(
    buildPackageVulnerabilitiesSuccessPayload(report).upstreamAdvisories,
  ).toBeNull();
});

it("qualifies a filtered zero alongside Related matches", () => {
  const report = fixture();
  Object.assign(report.security!, {
    assessmentStatus: "NON_AFFECTING",
    affectedVulnerabilityCount: 0,
    allVulnerabilityCount: 0,
    currentVersionAffected: false,
    vulnerabilities: [],
  });
  const text = formatPackageVulnerabilitiesTerminal(report, {
    filter: { minSeverity: "high" },
  }).replace(/\s+/g, " ");
  expect(text).toContain("No affected finding matches the severity filter.");
  expect(text).toContain("CVE-related");
});

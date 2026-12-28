import { describe, expect, it } from "bun:test";
import type {
  VulnerabilityCoverageGap,
  VulnerabilityReport,
} from "@githits/core-internal";
import { verifiedPaths } from "../../../core-internal/src/services/upgrade-path-test-helpers.js";
import { defaultVulnerabilityReport } from "../services/test-helpers.js";
import {
  buildPackageVulnerabilitiesSuccessPayload,
  computeBySeverity,
  FULL_FINDING_LIMIT,
  formatPackageVulnerabilitiesTerminal,
  vulnSeverityLabel,
} from "./package-vulnerabilities-response.js";
import { terminalWidth as measureTerminalWidth } from "./terminal-width.js";
import { compareVersionsAscending } from "./version-order.js";

const ESC = "\u001b";
const ANSI_SGR_PATTERN = new RegExp(`${ESC}\\[[0-9;]*m`, "g");

function stripAnsi(value: string): string {
  return value.replace(ANSI_SGR_PATTERN, "");
}

function containsTerminalControl(value: string): boolean {
  return Array.from(value).some((character) => {
    const code = character.codePointAt(0) ?? 0;
    return (code >= 0 && code <= 0x1f) || (code >= 0x7f && code <= 0x9f);
  });
}

function cloneFixture(): VulnerabilityReport {
  return structuredClone(defaultVulnerabilityReport);
}

/** The first three findings, which compact text renders as full blocks. */
function fewFindings(
  fixture: VulnerabilityReport = cloneFixture(),
): VulnerabilityReport {
  const security = fixture.security;
  if (security?.vulnerabilities)
    security.vulnerabilities = security.vulnerabilities.slice(
      0,
      FULL_FINDING_LIMIT,
    );
  return fixture;
}

/** `count` affected findings ordered by descending severity score. */
function manyFindings(count: number): VulnerabilityReport {
  const fixture = cloneFixture();
  const template = fixture.security?.vulnerabilities?.[1];
  if (!fixture.security || !template) throw new Error("fixture finding");
  fixture.security.vulnerabilities = Array.from({ length: count }, (_, i) => ({
    ...structuredClone(template),
    osvId: `GHSA-many-${String(i).padStart(4, "0")}`,
    severityScore: 9.9 - (i % 99) * 0.1,
  }));
  fixture.security.affectedVulnerabilityCount = count;
  return fixture;
}

function zeroVulnsFixture(): VulnerabilityReport {
  return {
    package: { name: "clean", registry: "NPM", version: "1.0.0" },
    security: {
      affectedVulnerabilityCount: 0,
      nonAffectingVulnerabilityCount: 0,
      allVulnerabilityCount: 0,
      currentVersionAffected: false,
      upgradePaths: [],
      vulnerabilities: [],
    },
  };
}

function transitiveVulnerabilityFixture(): VulnerabilityReport {
  return {
    package: { name: "express", registry: "NPM", version: "5.2.1" },
    security: {
      affectedVulnerabilityCount: 0,
      nonAffectingVulnerabilityCount: 0,
      allVulnerabilityCount: 0,
      currentVersionAffected: false,
      vulnerabilities: [],
      upgradePaths: [],
    },
    transitive: {
      affectedCount: 7,
      nonAffectingCount: 0,
      unknownCount: 0,
      totalCount: 7,
      advisoryScope: "AFFECTED",
      totalPackagesAnalyzed: 49,
      packageCount: 3,
      occurrenceCount: 7,
      calculatedAt: "2025-01-01T12:00:00Z",
      packages: [
        {
          affectedCount: 2,
          nonAffectingCount: 0,
          unknownCount: 0,
          totalCount: 2,
          registry: "PYPI",
          name: "zeta",
          occurrenceCount: 2,
          occurrences: [
            {
              version: "2.0.0",
              affectsResolvedVersion: true,
              matchedAffectedVersionRanges: [">= 1.0.0, < 2.1.0"],
              fixVersionsAboveResolved: ["2.1.0"],
              nearestFixedVersion: "2.1.0",
              advisory: {
                osvId: "GHSA-zeta-medium",
                aliases: [],
                summary: "Medium zeta issue",
                severityScore: 5.5,
                publishedAt: "2024-03-01T00:00:00Z",
                modifiedAt: "2024-03-02T00:00:00Z",
              },
            },
            {
              version: "2.0.0",
              affectsResolvedVersion: true,
              matchedAffectedVersionRanges: ["< 2.0.2"],
              fixVersionsAboveResolved: ["2.0.2"],
              nearestFixedVersion: "2.0.2",
              advisory: {
                osvId: "GHSA-zeta-low",
                summary: "Low zeta issue",
                severityScore: 1.1,
                publishedAt: "2024-02-01T00:00:00Z",
                modifiedAt: "2024-02-01T00:00:00Z",
              },
            },
          ],
        },
        {
          affectedCount: 3,
          nonAffectingCount: 0,
          unknownCount: 0,
          totalCount: 3,
          registry: "NPM",
          name: "body-parser",
          occurrenceCount: 3,
          occurrences: [
            {
              version: "1.19.0",
              affectsResolvedVersion: true,
              matchedAffectedVersionRanges: [">= 1.0.0, < 2.0.0"],
              fixVersionsAboveResolved: ["2.0.0"],
              nearestFixedVersion: "2.0.0",
              advisory: {
                osvId: "GHSA-body-mal",
                aliases: ["CVE-shared", "CVE-malware"],
                summary: "Malware body-parser issue",
                severityScore: 9.8,
                publishedAt: "2024-05-01T00:00:00Z",
                modifiedAt: "2024-05-01T00:00:00Z",
                isMalicious: true,
              },
            },
            {
              version: "1.19.0",
              affectsResolvedVersion: true,
              matchedAffectedVersionRanges: [">= 1.0.0, < 1.20.3"],
              fixVersionsAboveResolved: ["1.20.3", "2.0.0"],
              nearestFixedVersion: "1.20.3",
              advisory: {
                osvId: "GHSA-body-high",
                aliases: ["CVE-shared"],
                summary: "High body-parser issue",
                severityScore: 8.0,
                publishedAt: "2024-04-01T00:00:00Z",
                modifiedAt: "2024-06-02T00:00:00Z",
              },
            },
            {
              version: "1.19.1",
              affectsResolvedVersion: true,
              matchedAffectedVersionRanges: ["< 1.19.2"],
              fixVersionsAboveResolved: [],
              advisory: {
                aliases: ["CVE-unrated"],
                summary: "No score body-parser issue",
                publishedAt: "2024-01-01T00:00:00Z",
              },
            },
          ],
        },
        {
          affectedCount: 2,
          nonAffectingCount: 0,
          unknownCount: 0,
          totalCount: 2,
          registry: "NPM",
          name: "accepts",
          occurrenceCount: 2,
          occurrences: [
            {
              version: "1.3.8",
              affectsResolvedVersion: true,
              matchedAffectedVersionRanges: ["< 1.3.9"],
              fixVersionsAboveResolved: ["1.3.9"],
              nearestFixedVersion: "1.3.9",
              advisory: {
                osvId: "GHSA-accept-critical",
                summary: "Critical accepts issue",
                severityScore: 9.1,
                publishedAt: "2024-07-01T00:00:00Z",
              },
            },
            {
              version: "1.3.8",
              affectsResolvedVersion: true,
              matchedAffectedVersionRanges: ["< 1.3.9"],
              fixVersionsAboveResolved: ["1.3.9"],
              nearestFixedVersion: "1.3.9",
              advisory: {
                osvId: "GHSA-accept-low",
                summary: "Low accepts issue",
                severityScore: 3.2,
                publishedAt: "2024-01-15T00:00:00Z",
              },
            },
          ],
        },
      ],
    },
  };
}

describe("vulnSeverityLabel — CVSS banding", () => {
  it("lands at locked boundaries", () => {
    expect(vulnSeverityLabel(0.1)).toBe("low");
    expect(vulnSeverityLabel(3.9)).toBe("low");
    expect(vulnSeverityLabel(4.0)).toBe("medium");
    expect(vulnSeverityLabel(6.9)).toBe("medium");
    expect(vulnSeverityLabel(7.0)).toBe("high");
    expect(vulnSeverityLabel(8.9)).toBe("high");
    expect(vulnSeverityLabel(9.0)).toBe("critical");
    expect(vulnSeverityLabel(10.0)).toBe("critical");
  });

  it("returns undefined for null / zero / negative", () => {
    expect(vulnSeverityLabel(undefined)).toBeUndefined();
    expect(vulnSeverityLabel(null)).toBeUndefined();
    expect(vulnSeverityLabel(0)).toBeUndefined();
    expect(vulnSeverityLabel(-1)).toBeUndefined();
  });
});

describe("computeBySeverity — partitioning buckets", () => {
  it("counts malicious advisories only in the malware bucket; buckets partition total", () => {
    const advisories = cloneFixture().security?.vulnerabilities ?? [];
    const histogram = computeBySeverity(advisories);
    expect(histogram).toEqual({
      malware: 1,
      critical: 1,
      high: 1,
      medium: 1,
      low: 1,
      unrated: 1,
    });
    // Every advisory lands in exactly one bucket — the sum equals total.
    const total =
      defaultVulnerabilityReport.security?.affectedVulnerabilityCount ?? 0;
    const bucketSum =
      histogram.malware +
      histogram.critical +
      histogram.high +
      histogram.medium +
      histogram.low +
      histogram.unrated;
    expect(bucketSum).toBe(total);
  });

  it("malicious + high advisory counts only in malware bucket", () => {
    const histogram = computeBySeverity([
      { severityScore: 8.0, isMalicious: true },
    ]);
    expect(histogram.malware).toBe(1);
    expect(histogram.high).toBe(0);
  });

  it("null-severity non-malicious advisory counts as unrated", () => {
    const histogram = computeBySeverity([
      { severityScore: null as unknown as number, isMalicious: false },
    ]);
    expect(histogram).toEqual({
      malware: 0,
      critical: 0,
      high: 0,
      medium: 0,
      low: 0,
      unrated: 1,
    });
  });
});

describe("buildPackageVulnerabilitiesSuccessPayload — happy path", () => {
  it("shapes the full envelope from the default fixture", () => {
    const payload = buildPackageVulnerabilitiesSuccessPayload(
      defaultVulnerabilityReport,
    );
    expect(payload.registry).toBe("npm");
    expect(payload.name).toBe("express");
    expect(payload.version).toBe("4.18.0");
    expect(payload.summary.total).toBe(6);
    expect(payload.summary.affectedVulnerabilityCount).toBe(6);
    expect(payload.summary.nonAffectingVulnerabilityCount).toBe(0);
    expect(payload.summary.allVulnerabilityCount).toBe(6);
    expect(payload.summary.affected).toBe(true);
    expect(payload.summary.bySeverity).toEqual({
      malware: 1,
      critical: 1,
      high: 1,
      medium: 1,
      low: 1,
      unrated: 1,
    });
    expect(payload.advisories?.length).toBe(6);
    expect(payload.advisories?.[0]?.affectsInspectedVersion).toBe(true);
    expect(payload.advisories?.[0]?.matchedAffectedVersionRanges).toEqual([
      ">= 4.17.0, < 4.18.1",
    ]);
    expect(payload.upgradePaths).toEqual(["4.18.2"]);
  });

  it("places malicious advisory first in the sorted list", () => {
    const payload = buildPackageVulnerabilitiesSuccessPayload(
      defaultVulnerabilityReport,
    );
    expect(payload.advisories?.[0]?.isMalicious).toBe(true);
  });

  it("sorts non-malicious advisories severity desc → date desc → id asc", () => {
    const payload = buildPackageVulnerabilitiesSuccessPayload(
      defaultVulnerabilityReport,
    );
    const ids = payload.advisories?.map((a) => a.id);
    // malware first, then critical → high → medium → low → null-severity
    expect(ids).toEqual([
      "GHSA-mmmm-mmmm-mmmm", // malware
      "GHSA-cccc-cccc-cccc", // critical 9.2
      "GHSA-xxxx-xxxx-xxxx", // high 7.5
      "GHSA-yyyy-yyyy-yyyy", // medium 5.3
      "GHSA-zzzz-zzzz-zzzz", // low 3.2
      "GHSA-nnnn-nnnn-nnnn", // null severity
    ]);
  });
});

describe("buildPackageVulnerabilitiesSuccessPayload — transitive audit", () => {
  it("maps a positive audit completely, lowercases registries, and keeps occurrence aliases distinct", () => {
    const payload = buildPackageVulnerabilitiesSuccessPayload(
      transitiveVulnerabilityFixture(),
    );

    expect(payload.transitive).toEqual({
      scope: "resolved_dependencies",
      advisoryScope: "affected",
      withdrawnAdvisoriesIncluded: false,
      summary: {
        totalPackagesAnalyzed: 49,
        packageCount: 3,
        occurrenceCount: 7,
        affectedCount: 7,
        nonAffectingCount: 0,
        unknownCount: 0,
        totalCount: 7,
        bySeverity: {
          malware: 1,
          critical: 1,
          high: 1,
          medium: 1,
          low: 2,
          unrated: 1,
        },
      },
      calculatedAt: "2025-01-01T12:00:00Z",
      packages: [
        {
          registry: "npm",
          name: "accepts",
          occurrenceCount: 2,
          occurrences: [
            {
              resolvedVersion: "1.3.8",
              affectsResolvedVersion: true,
              id: "GHSA-accept-critical",
              summary: "Critical accepts issue",
              severity: 9.1,
              severityLabel: "critical",
              matchedAffectedVersionRanges: ["< 1.3.9"],
              fixVersionsAboveResolved: ["1.3.9"],
              nearestFixedVersion: "1.3.9",
              publishedAt: "2024-07-01",
            },
            {
              resolvedVersion: "1.3.8",
              affectsResolvedVersion: true,
              id: "GHSA-accept-low",
              summary: "Low accepts issue",
              severity: 3.2,
              severityLabel: "low",
              matchedAffectedVersionRanges: ["< 1.3.9"],
              fixVersionsAboveResolved: ["1.3.9"],
              nearestFixedVersion: "1.3.9",
              publishedAt: "2024-01-15",
            },
          ],
        },
        {
          registry: "npm",
          name: "body-parser",
          occurrenceCount: 3,
          occurrences: [
            {
              resolvedVersion: "1.19.0",
              affectsResolvedVersion: true,
              id: "GHSA-body-mal",
              aliases: ["CVE-shared", "CVE-malware"],
              summary: "Malware body-parser issue",
              severity: 9.8,
              severityLabel: "critical",
              matchedAffectedVersionRanges: [">= 1.0.0, < 2.0.0"],
              fixVersionsAboveResolved: ["2.0.0"],
              nearestFixedVersion: "2.0.0",
              publishedAt: "2024-05-01",
              isMalicious: true,
            },
            {
              resolvedVersion: "1.19.0",
              affectsResolvedVersion: true,
              id: "GHSA-body-high",
              aliases: ["CVE-shared"],
              summary: "High body-parser issue",
              severity: 8,
              severityLabel: "high",
              matchedAffectedVersionRanges: [">= 1.0.0, < 1.20.3"],
              fixVersionsAboveResolved: ["1.20.3", "2.0.0"],
              nearestFixedVersion: "1.20.3",
              publishedAt: "2024-04-01",
              modifiedAt: "2024-06-02",
            },
            {
              resolvedVersion: "1.19.1",
              affectsResolvedVersion: true,
              aliases: ["CVE-unrated"],
              summary: "No score body-parser issue",
              matchedAffectedVersionRanges: ["< 1.19.2"],
              fixVersionsAboveResolved: [],
              publishedAt: "2024-01-01",
            },
          ],
        },
        {
          registry: "pypi",
          name: "zeta",
          occurrenceCount: 2,
          occurrences: [
            {
              resolvedVersion: "2.0.0",
              affectsResolvedVersion: true,
              id: "GHSA-zeta-medium",
              summary: "Medium zeta issue",
              severity: 5.5,
              severityLabel: "medium",
              matchedAffectedVersionRanges: [">= 1.0.0, < 2.1.0"],
              fixVersionsAboveResolved: ["2.1.0"],
              nearestFixedVersion: "2.1.0",
              publishedAt: "2024-03-01",
              modifiedAt: "2024-03-02",
            },
            {
              resolvedVersion: "2.0.0",
              affectsResolvedVersion: true,
              id: "GHSA-zeta-low",
              summary: "Low zeta issue",
              severity: 1.1,
              severityLabel: "low",
              matchedAffectedVersionRanges: ["< 2.0.2"],
              fixVersionsAboveResolved: ["2.0.2"],
              nearestFixedVersion: "2.0.2",
              publishedAt: "2024-02-01",
            },
          ],
        },
      ],
    });
    expect(payload.transitive?.packages[1]?.occurrences).toHaveLength(3);
    expect(payload.transitive?.packages[1]?.occurrences[0]?.aliases).toContain(
      "CVE-shared",
    );
    expect(payload.transitive?.packages[1]?.occurrences[1]?.aliases).toContain(
      "CVE-shared",
    );
  });

  it("preserves transitive advisory-wide details in JSON", () => {
    const fixture = transitiveVulnerabilityFixture();
    const sourceOccurrence = fixture.transitive?.packages[0]?.occurrences[0];
    if (!sourceOccurrence) throw new Error("fixture missing source occurrence");
    const advisoryRanges = [">= 0.0.0, < 2.0.0"];
    const advisoryFixes = ["2.2.0"];
    sourceOccurrence.advisory.affectedVersionRanges = advisoryRanges;
    sourceOccurrence.advisory.fixedInVersions = advisoryFixes;

    const payload = buildPackageVulnerabilitiesSuccessPayload(fixture);
    const projectedOccurrence = payload.transitive?.packages
      .find((pkg) => pkg.name === "zeta")
      ?.occurrences.find((occurrence) => occurrence.id === "GHSA-zeta-medium");
    if (!projectedOccurrence) {
      throw new Error("projected advisory-wide details are missing");
    }

    expect(projectedOccurrence.affectedRanges).toEqual(advisoryRanges);
    expect(projectedOccurrence.fixedIn).toEqual(advisoryFixes);
    expect(projectedOccurrence.affectedRanges).not.toBe(advisoryRanges);
    expect(projectedOccurrence.fixedIn).not.toBe(advisoryFixes);
    expect(projectedOccurrence.matchedAffectedVersionRanges).toEqual([
      ">= 1.0.0, < 2.1.0",
    ]);
    expect(projectedOccurrence.fixVersionsAboveResolved).toEqual(["2.1.0"]);
  });

  it("omits unavailable transitive advisory-wide details from JSON", () => {
    const fixture = transitiveVulnerabilityFixture();
    const sourceOccurrences = fixture.transitive?.packages[0]?.occurrences;
    if (!sourceOccurrences?.[0] || !sourceOccurrences[1]) {
      throw new Error("fixture missing source occurrences");
    }
    sourceOccurrences[0].advisory.affectedVersionRanges = [];
    sourceOccurrences[0].advisory.fixedInVersions = [];
    sourceOccurrences[1].advisory.affectedVersionRanges = undefined;
    sourceOccurrences[1].advisory.fixedInVersions = undefined;

    const payload = buildPackageVulnerabilitiesSuccessPayload(fixture);
    const projectedOccurrences =
      payload.transitive?.packages.flatMap((pkg) => pkg.occurrences) ?? [];
    expect(projectedOccurrences).toHaveLength(7);
    for (const occurrence of projectedOccurrences) {
      expect(Object.hasOwn(occurrence, "affectedRanges")).toBe(false);
      expect(Object.hasOwn(occurrence, "fixedIn")).toBe(false);
    }
  });

  it("emits an exact checked-clean transitive block with an empty package list", () => {
    const fixture = transitiveVulnerabilityFixture();
    fixture.transitive = {
      affectedCount: 0,
      nonAffectingCount: 0,
      unknownCount: 0,
      totalCount: 0,
      advisoryScope: "AFFECTED",
      totalPackagesAnalyzed: 101,
      packageCount: 0,
      occurrenceCount: 0,
      packages: [],
    };
    expect(
      buildPackageVulnerabilitiesSuccessPayload(fixture).transitive,
    ).toEqual({
      scope: "resolved_dependencies",
      advisoryScope: "affected",
      withdrawnAdvisoriesIncluded: false,
      summary: {
        totalPackagesAnalyzed: 101,
        packageCount: 0,
        occurrenceCount: 0,
        affectedCount: 0,
        nonAffectingCount: 0,
        unknownCount: 0,
        totalCount: 0,
      },
      packages: [],
    });
  });

  it("preserves and labels historical dependency occurrences under all scope", () => {
    const fixture = transitiveVulnerabilityFixture();
    const sourceOccurrence = fixture.transitive?.packages[1]?.occurrences[1];
    if (!sourceOccurrence) throw new Error("fixture missing occurrence");
    const historical = structuredClone(sourceOccurrence);
    historical.affectsResolvedVersion = false;
    historical.matchedAffectedVersionRanges = [];
    historical.fixVersionsAboveResolved = [];
    delete historical.nearestFixedVersion;
    fixture.transitive = {
      affectedCount: 0,
      nonAffectingCount: 1,
      unknownCount: 0,
      totalCount: 1,
      advisoryScope: "ALL",
      totalPackagesAnalyzed: 49,
      packageCount: 1,
      occurrenceCount: 1,
      packages: [
        {
          affectedCount: 0,
          nonAffectingCount: 1,
          unknownCount: 0,
          totalCount: 1,
          registry: "NPM",
          name: "body-parser",
          occurrenceCount: 1,
          occurrences: [historical],
        },
      ],
    };

    const payload = buildPackageVulnerabilitiesSuccessPayload(fixture);
    expect(payload.transitive).toMatchObject({
      advisoryScope: "all",
      summary: { packageCount: 1, occurrenceCount: 1 },
      packages: [
        {
          occurrences: [
            {
              affectsResolvedVersion: false,
              matchedAffectedVersionRanges: [],
              fixVersionsAboveResolved: [],
            },
          ],
        },
      ],
    });

    const output = formatPackageVulnerabilitiesTerminal(fixture, {
      verbose: true,
      useColors: false,
      terminalWidth: 120,
    });
    expect(output).toContain(
      "1 advisory occurrence (0 affected, 1 non-affecting) in 1 dependency package",
    );
    expect(output).toContain("body-parser@1.19.0  [non-affecting]");
  });
});

describe("buildPackageVulnerabilitiesSuccessPayload — omission rules", () => {
  it("zero-vulns case strips summary blocks and omits advisories", () => {
    const payload = buildPackageVulnerabilitiesSuccessPayload(
      zeroVulnsFixture(),
    );
    expect(payload.summary).toEqual({
      scope: "direct_package",
      sourceCoverage: "unknown",
      feedFreshness: "unknown",
      total: 0,
      affectedVulnerabilityCount: 0,
      nonAffectingVulnerabilityCount: 0,
      allVulnerabilityCount: 0,
      affected: false,
    });
    expect(payload.advisories).toBeUndefined();
    expect(payload.upgradePaths).toBeUndefined();
  });

  it("reports non-affecting advisories separately from active version risk", () => {
    const fixture = zeroVulnsFixture();
    if (fixture.security) {
      fixture.security.nonAffectingVulnerabilityCount = 2;
      fixture.security.allVulnerabilityCount = 2;
    }
    const payload = buildPackageVulnerabilitiesSuccessPayload(fixture);
    expect(payload.summary.total).toBe(0);
    expect(payload.summary.nonAffectingVulnerabilityCount).toBe(2);
    expect(payload.summary.allVulnerabilityCount).toBe(2);
    expect(payload.advisories).toBeUndefined();
  });

  it("can return non-affecting advisory rows while preserving zero active risk", () => {
    const fixture = zeroVulnsFixture();
    if (fixture.security) {
      fixture.security.nonAffectingVulnerabilityCount = 1;
      fixture.security.allVulnerabilityCount = 1;
      fixture.security.vulnerabilities = [
        {
          osvId: "GHSA-old-old-old",
          summary: "Old vulnerable range",
          severityScore: 6.1,
          affectedVersionRanges: ["< 1.0.0"],
          affectedVersionRangesCount: 1,
          affectedVersionRangesTruncated: false,
          fixedInVersions: ["1.0.0"],
          publishedAt: "2024-01-01T00:00:00Z",
          affectsInspectedVersion: false,
          matchedAffectedVersionRanges: [],
          duplicateIds: [],
        },
      ];
    }
    const payload = buildPackageVulnerabilitiesSuccessPayload(fixture, {
      filter: { advisoryScope: "non_affecting" },
    });
    expect(payload.summary.total).toBe(0);
    expect(payload.summary.bySeverity).toEqual({ medium: 1 });
    expect(payload.filter).toEqual({ advisoryScope: "non_affecting" });
    expect(payload.advisories).toHaveLength(1);
    expect(payload.advisories?.[0]?.affectsInspectedVersion).toBe(false);
  });

  it("omits empty aliases / fixedIn / affectedRanges arrays", () => {
    const fixture = cloneFixture();
    const malware = fixture.security?.vulnerabilities?.[0];
    if (malware) {
      malware.aliases = [];
      malware.fixedInVersions = [];
    }
    const payload = buildPackageVulnerabilitiesSuccessPayload(fixture);
    const lean = payload.advisories?.[0];
    expect(lean?.aliases).toBeUndefined();
    expect(lean?.fixedIn).toBeUndefined();
    expect(lean?.affectedRanges).toEqual([">= 4.17.0, < 4.18.1"]);
  });

  it("omits modifiedAt when it equals publishedAt", () => {
    const fixture = cloneFixture();
    const advisory = fixture.security?.vulnerabilities?.find(
      (v) => v.osvId === "GHSA-yyyy-yyyy-yyyy",
    );
    if (advisory) advisory.modifiedAt = advisory.publishedAt;
    const payload = buildPackageVulnerabilitiesSuccessPayload(fixture);
    const lean = payload.advisories?.find(
      (a) => a.id === "GHSA-yyyy-yyyy-yyyy",
    );
    expect(lean?.modifiedAt).toBeUndefined();
  });

  it("includes modifiedAt only when it differs from publishedAt", () => {
    const payload = buildPackageVulnerabilitiesSuccessPayload(
      defaultVulnerabilityReport,
    );
    const lean = payload.advisories?.find(
      (a) => a.id === "GHSA-yyyy-yyyy-yyyy",
    );
    expect(lean?.modifiedAt).toBe("2024-04-02");
    expect(lean?.publishedAt).toBe("2024-03-12");
  });

  it("omits severity/severityLabel when score is null or non-positive", () => {
    const payload = buildPackageVulnerabilitiesSuccessPayload(
      defaultVulnerabilityReport,
    );
    const nullSeverity = payload.advisories?.find(
      (a) => a.id === "GHSA-nnnn-nnnn-nnnn",
    );
    expect(nullSeverity?.severity).toBeUndefined();
    expect(nullSeverity?.severityLabel).toBeUndefined();
  });

  it("only includes isMalicious when true", () => {
    const payload = buildPackageVulnerabilitiesSuccessPayload(
      defaultVulnerabilityReport,
    );
    const malware = payload.advisories?.find((a) => a.isMalicious === true);
    expect(malware?.isMalicious).toBe(true);
    const regular = payload.advisories?.find(
      (a) => a.id === "GHSA-xxxx-xxxx-xxxx",
    );
    expect(regular?.isMalicious).toBeUndefined();
  });

  it("includes withdrawnAt when set; withdrawn advisories sink to the bottom", () => {
    const fixture = cloneFixture();
    const advisory = fixture.security?.vulnerabilities?.find(
      (v) => v.osvId === "GHSA-yyyy-yyyy-yyyy",
    );
    if (advisory) advisory.withdrawnAt = "2024-05-01T00:00:00Z";
    const payload = buildPackageVulnerabilitiesSuccessPayload(fixture);
    const lean = payload.advisories?.find(
      (a) => a.id === "GHSA-yyyy-yyyy-yyyy",
    );
    expect(lean?.withdrawnAt).toBe("2024-05-01");
    // Withdrawn should be at the bottom of the list.
    expect(payload.advisories?.[payload.advisories.length - 1]?.id).toBe(
      "GHSA-yyyy-yyyy-yyyy",
    );
  });

  it("omits upgradePaths when empty", () => {
    const fixture = cloneFixture();
    if (fixture.security) fixture.security.upgradePaths = [];
    const payload = buildPackageVulnerabilitiesSuccessPayload(fixture);
    expect(payload.upgradePaths).toBeUndefined();
  });
});

describe("buildPackageVulnerabilitiesSuccessPayload — requestedVersion echo", () => {
  it("omits requestedVersion when caller supplied none", () => {
    const payload = buildPackageVulnerabilitiesSuccessPayload(
      defaultVulnerabilityReport,
    );
    expect(payload.requestedVersion).toBeUndefined();
  });

  it("omits requestedVersion when caller and backend match exactly", () => {
    const payload = buildPackageVulnerabilitiesSuccessPayload(
      defaultVulnerabilityReport,
      { requestedVersion: "4.18.0" },
    );
    expect(payload.requestedVersion).toBeUndefined();
  });

  it("surfaces requestedVersion on any non-empty divergence, including v-prefix forms", () => {
    // The vulnerabilities query takes a version string, not a git
    // ref. `v4.18.0` is a tag convention; no registry accepts it as
    // a canonical version, so surfacing the divergence here points
    // at a real caller mistake rather than masking it.
    const payload = buildPackageVulnerabilitiesSuccessPayload(
      defaultVulnerabilityReport,
      { requestedVersion: "v4.18.0" },
    );
    expect(payload.requestedVersion).toBe("v4.18.0");
  });

  it("includes requestedVersion on non-trivial mismatch", () => {
    const payload = buildPackageVulnerabilitiesSuccessPayload(
      defaultVulnerabilityReport,
      { requestedVersion: "4.17" },
    );
    expect(payload.requestedVersion).toBe("4.17");
  });

  it("echoes explicit filters additively in the JSON payload", () => {
    const payload = buildPackageVulnerabilitiesSuccessPayload(
      defaultVulnerabilityReport,
      { filter: { minSeverity: "high", includeWithdrawn: true } },
    );
    expect(payload.filter).toEqual({
      minSeverity: "high",
      includeWithdrawn: true,
    });
    expect(payload.advisories?.[0]?.id).toBe("GHSA-mmmm-mmmm-mmmm");
  });

  it("omits filter from JSON when caller supplied none", () => {
    const payload = buildPackageVulnerabilitiesSuccessPayload(
      defaultVulnerabilityReport,
    );
    expect(payload.filter).toBeUndefined();
  });

  it("partition invariant: bucket sum equals vulnerabilities.length (and summary.total when backend is consistent)", () => {
    // Client-side guarantee: the six buckets partition
    // `security.vulnerabilities[]`. In the default fixture the
    // backend also keeps `affectedVulnerabilityCount` in sync with the list
    // length, so the sum additionally matches `summary.total` — the
    // visible CLI / MCP reconciliation users see.
    const payload = buildPackageVulnerabilitiesSuccessPayload(
      defaultVulnerabilityReport,
    );
    const buckets = payload.summary.bySeverity ?? {};
    const sum =
      (buckets.malware ?? 0) +
      (buckets.critical ?? 0) +
      (buckets.high ?? 0) +
      (buckets.medium ?? 0) +
      (buckets.low ?? 0) +
      (buckets.unrated ?? 0);
    const returnedCount =
      defaultVulnerabilityReport.security?.vulnerabilities?.length ?? 0;
    expect(sum).toBe(returnedCount);
    expect(sum).toBe(payload.summary.total);
  });
});

describe("formatPackageVulnerabilitiesTerminal", () => {
  it.each([1, 3, 4, 10, 50])(
    "names all %i grouped advisory IDs once, in one row per check",
    (count) => {
      const ids = Array.from(
        { length: count },
        (_, index) =>
          `CVE-fixture-${String(index + 1).padStart(count > 9 ? 2 : 1, "0")}`,
      );
      const report = zeroVulnsFixture();
      report.security!.coverageGaps = ids.map((advisoryId) => ({
        check: "shipped_components",
        reason: "diverged_git_fix_boundary",
        message: "GitHits needs release evidence.",
        nextStep: "Check the publisher's affected releases.",
        advisoryId,
      }));
      // Identical messages that do not name an advisory group.
      const guidance =
        "GitHits needs release evidence. Check the publisher's affected releases.";

      const lines = formatPackageVulnerabilitiesTerminal(report, {
        terminalWidth: 1_000,
      }).split("\n");
      const row = lines.indexOf(`  ${guidance}`);
      expect(row).toBeGreaterThan(0);
      // One advisory is a lookup; several are one list.
      const named =
        count === 1
          ? `Details: githits vulns ${ids[0]}`
          : `IDs: ${ids.join(", ")}`;
      expect(lines.slice(row + 1, row + 6)).toEqual([
        `  ${named}`,
        "",
        "Source coverage and feed freshness unavailable.",
        "",
        "Use --verbose for complete evidence.",
      ]);
      const text = lines.join("\n");
      expect(text.match(/CVE-fixture-/g)).toHaveLength(count);
      expect(text).not.toContain("not shown");

      const mcp = formatPackageVulnerabilitiesTerminal(report, {
        terminalWidth: 240,
        surface: "mcp",
      });
      expect(mcp.replace(/\s+/g, " ")).toContain(
        count === 1 ? ` ${ids[0]}: ${guidance}` : `${guidance} ${named}`,
      );
      expect(mcp.match(/CVE-fixture-/g)).toHaveLength(count);
      expect(mcp).not.toContain("Details:");
      expect(mcp).not.toContain("not shown");

      // Verbose output groups them the same way.
      const verbose = formatPackageVulnerabilitiesTerminal(report, {
        terminalWidth: 140,
        verbose: true,
      }).split("\n");
      const at = verbose.findIndex((line) => line.trim() === guidance);
      const list = verbose.slice(at + 1, verbose.indexOf("", at));
      expect(list.map((line) => line.trim()).join(" ")).toBe(named);
    },
  );

  it("leaves shipped-code incompleteness to the listed gaps and their remainder", () => {
    const report = zeroVulnsFixture();
    Object.assign(report.security!, {
      assessmentComplete: false,
      assessmentReasons: ["SHIPPED_COMPONENTS_INCOMPLETE", "INVALID_RANGE"],
      coverageGaps: [
        ...Array.from({ length: 10 }, (_, index) => ({
          check: "package_version_ranges",
          reason: "invalid_range",
          advisoryId: `CVE-${index}`,
          message: "GitHits could not evaluate the advisory's affected range.",
          nextStep: "Check the publisher's ranges.",
        })),
        {
          check: "advisory_coverage",
          reason: "additional_checks",
          message: "2 more advisory checks are unresolved.",
          nextStep: "Use the JSON report for every check.",
        },
      ],
    });
    const text = formatPackageVulnerabilitiesTerminal(report, {
      verbose: true,
      terminalWidth: 200,
    });
    const lines = text.split("\n");
    const gapsAt = lines.indexOf("10 undecided advisories");
    expect(lines.slice(gapsAt - 2, gapsAt)).toEqual([
      "Advisory range could not be evaluated.",
      "",
    ]);
    expect(text).not.toContain("Bundled-component checks are incomplete");
    expect(text).toContain("2 more advisory checks are unresolved.");
  });

  it("keeps shipped-code incompleteness without listed gaps", () => {
    const report = zeroVulnsFixture();
    Object.assign(report.security!, {
      assessmentComplete: false,
      assessmentReasons: ["SHIPPED_COMPONENTS_INCOMPLETE"],
      coverageGaps: [],
    });
    expect(
      formatPackageVulnerabilitiesTerminal(report, { verbose: true }),
    ).toContain("Bundled-component checks are incomplete.");
  });

  it("names each advisory beside a message that does not name it", () => {
    const report = zeroVulnsFixture();
    report.security!.coverageGaps = ["CVE-2024-25062", "CVE-2024-34459"].map(
      (advisoryId) => ({
        check: "shipped_components",
        reason: "diverged_git_fix_boundary",
        advisoryId,
        message: "The recorded Git boundaries are not settled.",
        nextStep: "Check the publisher's affected releases.",
      }),
    );
    const guidance =
      "The recorded Git boundaries are not settled. Check the publisher's affected releases.";
    const compact = (surface: "cli" | "mcp") =>
      formatPackageVulnerabilitiesTerminal(report, {
        surface,
        terminalWidth: 200,
      }).split("\n");
    const cli = compact("cli");
    const row = cli.indexOf(`  ${guidance}`);
    expect(cli[row - 1]).toBe("2 undecided advisories");
    expect(cli[row + 1]).toBe("  IDs: CVE-2024-25062, CVE-2024-34459");
    expect(cli.filter((line) => line.includes(guidance))).toHaveLength(1);
    expect(compact("mcp").slice(0, row + 2)).toEqual(cli.slice(0, row + 2));
    for (const surface of ["cli", "mcp"] as const) {
      const verbose = formatPackageVulnerabilitiesTerminal(report, {
        surface,
        verbose: true,
        terminalWidth: 200,
      });
      expect(verbose).toContain(
        `  ${guidance}\n  IDs: CVE-2024-25062, CVE-2024-34459\n`,
      );
    }
  });

  describe("a distribution check about one bundled component", () => {
    const check = {
      check: "shipped_components",
      reason: "distribution_fix_unresolved",
      message: "GitHits found no stored fix record for this verified build.",
      nextStep: "Check the distribution advisories.",
      progress: "STOPPED",
      undecidedAdvisoryIds: null as string[] | null,
      component: "libfoo",
      componentVersion: "2.1.0",
      platform: "linux-x64",
    };
    const release = {
      check: "release_source",
      reason: "release_ref_not_found",
      message: "GitHits could not match this release to a public ref.",
      nextStep: "Check the publisher's source declaration.",
      progress: "STOPPED",
      undecidedAdvisoryIds: null,
    };
    const ids = Array.from({ length: 14 }, (_, at) => `CVE-2030-${1000 + at}`);
    const row = {
      component: "libfoo",
      componentVersion: "2.1.0",
      platform: "linux-x64",
      unresolvedAdvisoryCount: 14,
      continuingAdvisoryCount: 0,
      reasons: [
        {
          summary: "No fix record matches.",
          nextStep: "Check the distribution advisories.",
          progress: "STOPPED",
          advisoryCount: 14,
          advisoryIds: ids,
        },
      ],
    };
    const group = {
      component: "libfoo",
      componentVersion: "2.1.0",
      platform: "linux-x64",
      uncertaintyFlags: [],
      componentAdvisories: [
        { advisoryId: "CVE-2030-0001", severityScore: 8.5 },
      ],
      artifactPath: "a.whl",
      matchBasis: "VERIFIED_NATIVE_IDENTITY",
      advisoryCount: 1,
      componentSeveritySummary: {
        critical: 0,
        high: 1,
        medium: 0,
        low: 0,
        unscored: 0,
        highestScore: 8.5,
      },
    };
    const render = (
      security: object,
      surface: "cli" | "mcp",
      verbose: boolean,
      advisoryScope?: "non_affecting",
    ) => {
      const report = zeroVulnsFixture();
      Object.assign(report.security!, {
        assessmentComplete: false,
        coverageGaps: [check, release],
        ...security,
      });
      return formatPackageVulnerabilitiesTerminal(report, {
        surface,
        verbose,
        terminalWidth: 200,
        ...(advisoryScope && { filter: { advisoryScope } }),
      });
    };
    const affected = {
      assessmentStatus: "AFFECTED",
      currentVersionAffected: true,
      affectedVulnerabilityCount: 1,
      regularAffectedVulnerabilityCount: 0,
      bundledAdvisoryGroups: [group],
    };
    const line = `    Check incomplete: ${check.message} ${check.nextStep}`;
    const releaseSection = `Incomplete checks for this release\n  ${release.message} ${release.nextStep}\n`;
    const cases = (["cli", "mcp"] as const).flatMap((surface) =>
      [false, true].map((verbose) => [surface, verbose] as const),
    );

    it.each(cases)(
      "goes with the undecided row in verbose text, else the affected component (%s, verbose=%s)",
      (surface, verbose) => {
        const both = render(
          { ...affected, componentCoverage: [row] },
          surface,
          verbose,
        );
        // Verbose text lists the undecided rows; compact text only counts them.
        expect(both).toContain(
          verbose
            ? `\n  libfoo 2.1.0: 14 advisories\n${line}\n`
            : `    IDs: CVE-2030-0001\n${line}\n`,
        );
        expect(both).toContain("whether 14 more bundled advisories apply.");
        expect(both.split(check.message)).toHaveLength(2);
        expect(both).toContain(releaseSection);

        const only = render(affected, surface, verbose);
        const at = only.indexOf(line);
        expect(at).toBeGreaterThan(only.indexOf("Affected bundled components"));
        expect(at).toBeLessThan(only.indexOf("Incomplete checks"));
        expect(only.split(check.message)).toHaveLength(2);
        expect(only).toContain(releaseSection);
        expect(only).not.toContain("for bundled components");
      },
    );

    it.each(cases)(
      "names its component when the scope hides the affected ones (%s, verbose=%s)",
      (surface, verbose) => {
        expect(render(affected, surface, verbose, "non_affecting")).toContain(
          `Incomplete checks for bundled components\n  libfoo 2.1.0 (Linux x64): ${check.message} ${check.nextStep}\n\n${releaseSection}`,
        );
      },
    );

    it.each(cases)(
      "folds into the row once it counts its advisories (%s, verbose=%s)",
      (surface, verbose) => {
        const message =
          "GitHits checked the verified build and found no stored distribution fix record for 14 libfoo advisories (CVE-2030-1000, CVE-2030-1001, CVE-2030-1002, +11 more).";
        const text = render(
          {
            coverageGaps: [
              {
                ...check,
                message,
                advisoryId: null,
                advisoryCount: 14,
                advisoryIds: ids,
                undecidedAdvisoryIds: ids,
              },
              release,
            ],
            componentCoverage: [row],
          },
          surface,
          verbose,
        );
        expect(text).toContain(
          "GitHits could not determine whether 14 bundled advisories apply.",
        );
        expect(text.includes("\n  libfoo 2.1.0: 14 advisories\n")).toBe(
          verbose,
        );
        expect(text).not.toMatch(/\b28\b|14 undecided advisories/);
        // Verbose text keeps the wording that the row lacks.
        expect(text.split(`Also: ${message}`)).toHaveLength(verbose ? 2 : 1);
        expect(text).not.toMatch(/Check incomplete|for bundled components/);
        if (!verbose) expect(text).not.toContain("CVE-2030-1");
        expect(text).toContain(releaseSection);
      },
    );
  });

  it("replaces component-scoped gaps with a count per bundled component, and reasons and IDs in verbose text", () => {
    const report = zeroVulnsFixture();
    const ids = Array.from({ length: 100 }, (_, at) => `CVE-2030-${1000 + at}`);
    Object.assign(report.security!, {
      assessmentComplete: false,
      coverageGaps: [
        {
          check: "release_source",
          reason: "release_ref_not_found",
          message: "GitHits could not match this release to a public ref.",
          nextStep: "Check the publisher's source declaration.",
          progress: "STOPPED",
        },
        {
          check: "shipped_components",
          reason: "bundled_git_scope_unresolved",
          message: "10 libfoo advisories. The branches diverge.",
          nextStep: "Check the publisher's affected releases.",
          progress: "STOPPED",
          advisoryCount: 10,
          advisoryIds: ids.slice(0, 10),
          component: "libfoo",
          componentVersion: "2.1.0",
          platform: "manylinux_2_28_x86_64",
        },
        {
          check: "advisory_coverage",
          reason: "additional_advisory_gaps",
          message: "90 more advisories have incomplete checks for libfoo.",
          nextStep: "Check the publisher's affected releases.",
          progress: "STOPPED",
          advisoryCount: 90,
          advisoryIds: ids.slice(10),
          component: "libfoo",
          componentVersion: "2.1.0",
          platform: "manylinux_2_28_x86_64",
        },
      ],
      componentCoverage: [
        {
          component: "libfoo",
          componentVersion: "2.1.0",
          platform: "manylinux_2_28_x86_64",
          unresolvedAdvisoryCount: 100,
          continuingAdvisoryCount: 0,
          reasons: [
            {
              reasonCode: "bundled_git_scope_unresolved",
              summary:
                "The last affected commits in the advisory are on another branch, so Git history cannot show whether this release is affected.",
              nextStep: "Check which releases the publisher lists as affected.",
              progress: "STOPPED",
              advisoryCount: 100,
              advisoryIds: ids,
            },
          ],
        },
      ],
    });
    const render = (surface: "cli" | "mcp", verbose = false) =>
      formatPackageVulnerabilitiesTerminal(report, {
        surface,
        verbose,
        terminalWidth: 80,
      });
    const cli = render("cli");
    expect(cli).toContain(
      [
        "No advisories are confirmed to affect this version; GitHits could not determine",
        "whether 100 bundled advisories apply.",
        "Reasons and IDs: githits pkg vulns 'npm:clean@1.0.0' --verbose",
      ].join("\n"),
    );
    expect(cli.split("could not determine")).toHaveLength(2);
    expect(cli).not.toContain("90 more advisories");
    expect(cli).not.toContain("10 libfoo advisories");
    const mcp = render("mcp");
    expect(mcp).toContain(
      'whether 100 bundled advisories apply.\nReasons and IDs: pkg_vulns target="npm:clean@1.0.0" verbose=true\n',
    );
    for (const text of [cli, mcp])
      expect(text).not.toMatch(/CVE-2030|another branch/);
    for (const surface of ["cli", "mcp"] as const) {
      const verbose = render(surface, true);
      expect(verbose.replace(/,\n {8}/g, ", ")).toContain(
        [
          "GitHits could not determine whether 100 bundled advisories apply.",
          "  libfoo 2.1.0: 100 advisories",
          "    Check which releases the publisher lists as affected.",
          "      100: The last affected commits in the advisory are on another branch, so",
          "        Git history cannot show whether this release is affected.",
          `        IDs: ${ids.join(", ")}`,
        ].join("\n"),
      );
      // What these gaps add follows the reason that lists their IDs.
      expect(verbose).toMatch(/\n {8}Also: 10 libfoo advisories/);
      expect(verbose).not.toContain("Reasons and IDs");
      // Once for the reason and once for the gap about 90 of its IDs.
      expect(verbose.match(/CVE-2030-1050\b/g)).toHaveLength(2);
    }
    for (const compactJson of [false, true]) {
      const payload = buildPackageVulnerabilitiesSuccessPayload(report, {
        compactJson,
      });
      expect(payload.summary.componentCoverage).toEqual(
        report.security!.componentCoverage,
      );
    }
  });

  it("adds the general incomplete line only where nothing else explains it", () => {
    const general = "Some advisory results could not be determined.";
    const render = (over: object, verbose = false) => {
      const report = zeroVulnsFixture();
      Object.assign(report.security!, { assessmentComplete: false, ...over });
      return formatPackageVulnerabilitiesTerminal(report, {
        verbose,
        terminalWidth: 200,
      });
    };
    const row = {
      component: "libfoo",
      componentVersion: "1",
      platform: "any",
      unresolvedAdvisoryCount: 1,
      continuingAdvisoryCount: 0,
      advisoryIds: ["CVE-2030-0001"],
      reasons: [],
    };
    for (const verbose of [false, true]) {
      expect(render({}, verbose).split(general)).toHaveLength(2);
      const counted = render({ componentCoverage: [row] }, verbose);
      expect(counted).toContain(
        "GitHits could not determine whether 1 bundled advisory applies",
      );
      expect(counted).not.toContain(general);
      const undecided = render({ unknownVulnerabilityCount: 1 }, verbose);
      expect(undecided).toContain("1 advisory undecided");
      expect(undecided).not.toContain(general);
    }
  });

  it("prints no section for component rows without unresolved advisories, but keeps them in JSON", () => {
    const plain = zeroVulnsFixture();
    const report = zeroVulnsFixture();
    const rows = [
      {
        component: "OpenSSL",
        componentVersion: "1.1.1w",
        platform: "any",
        unresolvedAdvisoryCount: 0,
        continuingAdvisoryCount: 0,
        reasons: [],
      },
    ];
    report.security!.componentCoverage = rows;
    for (const surface of ["cli", "mcp"] as const)
      for (const verbose of [false, true])
        expect(
          formatPackageVulnerabilitiesTerminal(report, { surface, verbose }),
        ).toBe(
          formatPackageVulnerabilitiesTerminal(plain, { surface, verbose }),
        );
    expect(
      buildPackageVulnerabilitiesSuccessPayload(report).summary
        .componentCoverage,
    ).toEqual(rows);
    // Without an undecided bundled section, the general pointer stays.
    report.security!.coverageGaps = [
      {
        check: "advisory_sources",
        reason: "fixture",
        message: "Fixture message.",
        nextStep: "Fixture action.",
      },
    ];
    const text = formatPackageVulnerabilitiesTerminal(report);
    expect(text).toContain("Use --verbose for complete evidence.");
    expect(text).not.toContain("Files and evidence:");
  });

  it("names every ID of a grouped package gap on both surfaces", () => {
    const report = zeroVulnsFixture();
    const ids = [
      "CVE-2030-3001",
      "CVE-2030-3002",
      "CVE-2030-3003",
      "CVE-2030-3004",
    ];
    report.security!.assessmentComplete = false;
    report.security!.coverageGaps = [
      {
        check: "repository_release",
        reason: "disputed_release",
        message: "4 advisories dispute this release.",
        nextStep: "Check the release notes.",
        advisoryCount: 4,
        advisoryIds: ids,
      },
    ];
    for (const verbose of [false, true]) {
      const cli = formatPackageVulnerabilitiesTerminal(report, { verbose });
      expect(cli).toContain(`IDs: ${ids.join(", ")}`);
      const mcp = formatPackageVulnerabilitiesTerminal(report, {
        surface: "mcp",
        verbose,
      });
      expect(mcp).toContain(ids.join(", "));
    }
  });

  it("wraps a long ID list under its indent", () => {
    const ids = [
      "-GHSA-dash",
      ...Array.from({ length: 9 }, (_, index) => `CVE-2026-10000${index + 1}`),
    ];
    const report = zeroVulnsFixture();
    report.security!.coverageGaps = ids.map((advisoryId) => ({
      check: "shipped_components",
      reason: "invalid_range",
      message: `${advisoryId} — The range is invalid.`,
      nextStep: "Check the publisher's ranges.",
      advisoryId,
    }));
    const lines = formatPackageVulnerabilitiesTerminal(report, {
      terminalWidth: 80,
    }).split("\n");
    const row = lines.indexOf("10 undecided advisories");
    expect(lines.slice(row + 1, row + 9)).toEqual([
      "  The range is invalid. Check the publisher's ranges.",
      "  IDs: -GHSA-dash, CVE-2026-100001, CVE-2026-100002, CVE-2026-100003,",
      "  CVE-2026-100004, CVE-2026-100005, CVE-2026-100006, CVE-2026-100007,",
      "  CVE-2026-100008, CVE-2026-100009",
      "",
      "Source coverage and feed freshness unavailable.",
      "",
      "Use --verbose for complete evidence.",
    ]);
    expect(lines.join("\n")).not.toContain("not shown");
  });

  it.each([
    ["cli", false],
    ["cli", true],
    ["mcp", false],
    ["mcp", true],
  ] as const)(
    "leads with findings, then undecided advisories, report checks and the pointer (%s, verbose=%s)",
    (surface, verbose) => {
      const report = zeroVulnsFixture();
      Object.assign(report.security!, {
        assessmentStatus: "AFFECTED",
        assessmentComplete: false,
        affectedVulnerabilityCount: 1,
        regularAffectedVulnerabilityCount: 0,
        currentVersionAffected: true,
        bundledAdvisoryGroups: [
          {
            component: "libfoo",
            componentVersion: "2.1.0",
            platform: "any",
            uncertaintyFlags: ["DOWNSTREAM_PATCH_STATE"],
            componentAdvisories: [
              { advisoryId: "CVE-2030-0001", severityScore: 8.5 },
            ],
            artifactPath: "a.whl",
            matchBasis: "VERIFIED_NATIVE_IDENTITY",
            advisoryCount: 1,
            componentSeveritySummary: {
              critical: 0,
              high: 1,
              medium: 0,
              low: 0,
              unknown: 0,
              highestScore: 8.5,
            },
          },
        ],
        componentCoverage: [
          {
            component: "libbar",
            componentVersion: "3.0",
            platform: "any",
            unresolvedAdvisoryCount: 1,
            continuingAdvisoryCount: 0,
            reasons: [
              {
                summary: "Fixture reason.",
                nextStep: "Fixture component action.",
                progress: "stopped",
                advisoryCount: 1,
                advisoryIds: ["CVE-2030-0002"],
              },
            ],
          },
        ],
        coverageGaps: [
          {
            check: "advisory_sources",
            reason: "fixture",
            message: "Fixture release-wide message.",
            nextStep: "Fixture release-wide action.",
          },
        ],
      });
      const text = formatPackageVulnerabilitiesTerminal(report, {
        surface,
        verbose,
        terminalWidth: 100,
      });
      const lines = text.split("\n");
      const at = [
        "Affected bundled components",
        "CVE-2030-0001",
        "GitHits could not determine whether 1 more bundled advisory applies.",
        ...(verbose
          ? ["CVE-2030-0002"]
          : [
              surface === "cli"
                ? "Reasons and IDs: githits pkg vulns 'npm:clean@1.0.0' --verbose"
                : 'Reasons and IDs: pkg_vulns target="npm:clean@1.0.0" verbose=true',
            ]),
        "Incomplete checks for this release",
        "Fixture release-wide message. Fixture release-wide action.",
      ].map((part) => lines.findIndex((line) => line.includes(part)));
      expect(at).not.toContain(-1);
      expect(at).toEqual([...at].sort((a, b) => a - b));
      expect(text).not.toMatch(/unresolved|Use (--verbose|verbose=true)/i);
      // The caveat about version matches stands beside those matches.
      const caveat = lines.findIndex((line) =>
        /vendor patches not checked/i.test(line),
      );
      expect(caveat).toBeGreaterThanOrEqual(at[0]!);
      expect(caveat).toBeLessThan(at[2]!);
    },
  );

  it("shows a report-wide gap under a label of its own", () => {
    const report = zeroVulnsFixture();
    report.security!.coverageGaps = [
      {
        check: "cve_list_package_claims",
        reason: "projection_incomplete",
        message: "GitHits is still importing CVE List package claims.",
        nextStep: "Retry when the import finishes.",
      },
    ];

    const output = formatPackageVulnerabilitiesTerminal(report, {
      terminalWidth: 120,
    });
    expect(output).toContain(
      "\n\nIncomplete checks for this release\n  GitHits is still importing CVE List package claims. Retry when the import finishes.",
    );
    expect(output).not.toContain("undecided advisory check");
  });

  it("cites the original publication on direct and transitive findings with one URL per source", () => {
    const report = transitiveVulnerabilityFixture();
    const occurrence = report.transitive!.packages[0]!.occurrences[0]!;
    const directId = "GHSA-direct";
    const sharedUrl = "https://example.com/security/shared";
    const alternateUrl = "https://rustsec.org/advisories/RUSTSEC-example.html";
    const sharedPublication = {
      advisoryId: directId,
      originalId: "GHSA-original",
      sourcePublisher: "OSV",
      url: sharedUrl,
    };
    const alternatePublication = {
      ...sharedPublication,
      originalId: "RUSTSEC-example",
      url: alternateUrl,
    };
    const unrelated = {
      ...sharedPublication,
      advisoryId: "GHSA-unselected",
      url: "https://example.com/security/unselected",
    };
    report.security = {
      affectedVulnerabilityCount: 1,
      nonAffectingVulnerabilityCount: 0,
      allVulnerabilityCount: 1,
      vulnerabilities: [
        {
          osvId: directId,
          affectsInspectedVersion: true,
          fixedInVersions: ["5.3.0"],
          advisoryPublications: [
            sharedPublication,
            alternatePublication,
            unrelated,
          ],
        },
      ],
    };
    occurrence.advisory.advisoryPublications = [
      {
        ...sharedPublication,
        advisoryId: occurrence.advisory.osvId!,
      },
    ];

    const text = formatPackageVulnerabilitiesTerminal(report);
    expect(text).toContain("GHSA-direct [1,2]");
    expect(text).toContain("fixed in 5.3.0");
    expect(text).toContain("zeta@2.0.0  GHSA-zeta-medium [1]  fix 2.1.0");
    expect(text).toContain(`[1] GHSA-original (OSV) - ${sharedUrl}`);
    expect(text).toMatch(/\[2\] OSV:\s+https:\/\/rustsec\.org/);
    expect(text.split(sharedUrl)).toHaveLength(2);
    expect(text.split(alternateUrl)).toHaveLength(2);
    expect(text).not.toContain(unrelated.url);
    const json = buildPackageVulnerabilitiesSuccessPayload(report);
    expect(json.advisories?.[0]?.advisoryPublications).toEqual([
      sharedPublication,
      alternatePublication,
      unrelated,
    ]);
    expect(
      json.transitive?.packages
        .flatMap((pkg) => pkg.occurrences)
        .find((row) => row.id === occurrence.advisory.osvId)
        ?.advisoryPublications,
    ).toEqual(occurrence.advisory.advisoryPublications);
  });

  it.each([
    { surface: "cli" as const, verbose: false },
    { surface: "cli" as const, verbose: true },
    { surface: "mcp" as const, verbose: false },
    { surface: "mcp" as const, verbose: true },
  ])(
    "labels each mixed-scope advisory's inspected-version status %j",
    (options) => {
      const fixture = zeroVulnsFixture();
      fixture.security = {
        affectedVulnerabilityCount: 1,
        nonAffectingVulnerabilityCount: 1,
        allVulnerabilityCount: 2,
        currentVersionAffected: true,
        vulnerabilities: [
          {
            osvId: "GHSA-historical",
            summary: "Already fixed critical issue",
            severityScore: 10,
            affectsInspectedVersion: false,
          },
          {
            osvId: "GHSA-affecting",
            summary: "Current high issue",
            severityScore: 8,
            affectsInspectedVersion: true,
          },
        ],
      };
      const output = formatPackageVulnerabilitiesTerminal(fixture, {
        ...options,
        useColors: false,
        filter: { advisoryScope: "all" },
      });
      expect(output).toContain("1 advisory affects this version");
      expect(output).toMatch(/GHSA-historical\s+\[non-affecting\]/);
      expect(output).toMatch(/GHSA-affecting\s+\[affects this version\]/);
      expect(
        buildPackageVulnerabilitiesSuccessPayload(fixture).advisories,
      ).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            id: "GHSA-historical",
            affectsInspectedVersion: false,
          }),
          expect.objectContaining({
            id: "GHSA-affecting",
            affectsInspectedVersion: true,
          }),
        ]),
      );
    },
  );

  it("leaves advisory applicability unlabeled when the service omits it", () => {
    const fixture = cloneFixture();
    for (const advisory of fixture.security?.vulnerabilities ?? []) {
      delete advisory.affectsInspectedVersion;
    }
    const output = formatPackageVulnerabilitiesTerminal(fixture, {
      filter: { advisoryScope: "all" },
      verbose: true,
    });
    expect(output).not.toContain("[non-affecting]");
    expect(output).not.toContain("[affects this version]");
  });

  it("appends positive resolved-dependency evidence after direct clean evidence", () => {
    const output = formatPackageVulnerabilitiesTerminal(
      transitiveVulnerabilityFixture(),
      { useColors: false, terminalWidth: 120 },
    );
    expect(output).toContain(
      "No known advisories affect this version.\nSource coverage and feed freshness unavailable.\n\nResolved dependencies",
    );
    expect(output).toContain(
      "7 affected advisory occurrences in 3 dependency packages; 49 resolved package versions checked.",
    );
    expect(output).toContain(
      "1 MALWARE | 1 critical | 1 high | 1 medium | 2 low | 1 unrated",
    );
    expect(output).toContain(
      "MALWARE   body-parser@1.19.0  GHSA-body-mal  fix 2.0.0",
    );
    expect(output).toContain(
      "critical  accepts@1.3.8  GHSA-accept-critical  fix 1.3.9",
    );
    expect(output.indexOf("Resolved dependencies")).toBeGreaterThan(
      output.indexOf("No known advisories affect this version."),
    );
  });

  it("renders exact zero and singular transitive wording", () => {
    const zero = transitiveVulnerabilityFixture();
    zero.transitive = {
      affectedCount: 0,
      nonAffectingCount: 0,
      unknownCount: 0,
      totalCount: 0,
      advisoryScope: "AFFECTED",
      totalPackagesAnalyzed: 1,
      packageCount: 0,
      occurrenceCount: 0,
      packages: [],
    };
    const zeroOutput = formatPackageVulnerabilitiesTerminal(zero, {
      useColors: false,
      terminalWidth: 120,
    });
    expect(zeroOutput).toContain(
      "No affected advisory occurrences found; 1 resolved package version checked.",
    );

    const singular = transitiveVulnerabilityFixture();
    const firstPackage = singular.transitive?.packages[0];
    const firstOccurrence = firstPackage?.occurrences[0];
    if (!firstPackage || !firstOccurrence) {
      throw new Error("fixture missing singular transitive occurrence");
    }
    singular.transitive = {
      affectedCount: 1,
      nonAffectingCount: 0,
      unknownCount: 0,
      totalCount: 1,
      advisoryScope: "AFFECTED",
      totalPackagesAnalyzed: 1,
      packageCount: 1,
      occurrenceCount: 1,
      packages: [
        {
          ...firstPackage,
          affectedCount: 1,
          nonAffectingCount: 0,
          unknownCount: 0,
          totalCount: 1,
          occurrenceCount: 1,
          occurrences: [firstOccurrence],
        },
      ],
    };
    const singularOutput = formatPackageVulnerabilitiesTerminal(singular, {
      useColors: false,
      terminalWidth: 120,
    });
    expect(singularOutput).toContain(
      "1 affected advisory occurrence in 1 dependency package; 1 resolved package version checked.",
    );
  });

  it("puts each compact transitive fix or unfixed range on the headline", () => {
    for (const surface of ["cli", "mcp"] as const) {
      const lines = formatPackageVulnerabilitiesTerminal(
        transitiveVulnerabilityFixture(),
        { useColors: false, surface, terminalWidth: 120 },
      ).split("\n");
      const section = lines.slice(lines.indexOf("Resolved dependencies"));
      const row = section.findIndex((line) => line.includes("GHSA-body-mal"));
      // One headline and the title; no range or fix rows.
      expect(section.slice(row, row + 3)).toEqual([
        "  MALWARE   body-parser@1.19.0  GHSA-body-mal  fix 2.0.0",
        "            Malware body-parser issue",
        expect.stringMatching(/^ {2}critical +accepts@1\.3\.8 /),
      ]);
      expect(section.join("\n")).not.toMatch(/^ +(matched|nearest fix) /m);
      const unfixed = section.find(
        (line) => line.includes("affected") && line.includes("no fix reported"),
      );
      expect(unfixed).toMatch(/ {2}affected .+, no fix reported$/);
    }
    // Without room, the matched and nearest fix rows stay.
    const narrow = formatPackageVulnerabilitiesTerminal(
      transitiveVulnerabilityFixture(),
      { useColors: false, terminalWidth: 50 },
    ).split("\n");
    const row = narrow.findIndex((line) => line.includes("GHSA-body-mal"));
    expect(narrow[row]).toBe("  MALWARE   body-parser@1.19.0  GHSA-body-mal");
    expect(narrow.slice(row + 1, row + 4)).toEqual([
      "            Malware body-parser issue",
      "            matched         >= 1.0.0, < 2.0.0",
      "            nearest fix     2.0.0",
    ]);
    // Verbose keeps the full rows.
    const verbose = formatPackageVulnerabilitiesTerminal(
      transitiveVulnerabilityFixture(),
      { useColors: false, verbose: true, terminalWidth: 120 },
    );
    expect(verbose).toContain(
      "  MALWARE   body-parser@1.19.0  GHSA-body-mal\n",
    );
    expect(verbose).toContain("            nearest fix     2.0.0");
  });

  describe("compact transitive headline boundaries", () => {
    const single = (
      name: string,
      summary: string,
      ranges: string[],
      nearest?: string,
    ): VulnerabilityReport => {
      const fixture = transitiveVulnerabilityFixture();
      const transitive = fixture.transitive!;
      const pkg = transitive.packages[1]!;
      transitive.packages = [
        {
          ...pkg,
          name,
          affectedCount: 1,
          totalCount: 1,
          occurrenceCount: 1,
          occurrences: [
            {
              version: "1.0.0",
              affectsResolvedVersion: true,
              matchedAffectedVersionRanges: ranges,
              fixVersionsAboveResolved: nearest ? [nearest] : [],
              ...(nearest ? { nearestFixedVersion: nearest } : {}),
              advisory: {
                osvId: "GHSA-edge",
                summary,
                severityScore: 7.5,
                publishedAt: "2024-01-01T00:00:00Z",
                modifiedAt: "2024-01-01T00:00:00Z",
              },
            },
          ],
        },
      ];
      Object.assign(transitive, {
        affectedCount: 1,
        totalCount: 1,
        packageCount: 1,
        occurrenceCount: 1,
      });
      return fixture;
    };
    const section = (report: VulnerabilityReport, terminalWidth: number) => {
      const lines = formatPackageVulnerabilitiesTerminal(report, {
        useColors: false,
        surface: "mcp",
        terminalWidth,
      }).split("\n");
      const row = lines.findIndex((line) => line.includes("GHSA-edge"));
      return lines.slice(row, row + 4);
    };

    it.each([
      ["an ASCII package", "edge-pkg", "Edge title"],
      // Wide characters count by display width, not code units.
      [
        "a wide-character package and title",
        "パッケージ",
        "解析の問題 Überlauf",
      ],
    ])("fits the fix at exactly the width for %s", (_, name, title) => {
      const report = single(name, title, ["<2.0.0"], "2.0.0");
      const headline = `  high      ${name}@1.0.0  GHSA-edge  fix 2.0.0`;
      const width = measureTerminalWidth(headline);
      expect(section(report, width).slice(0, 2)).toEqual([
        headline,
        `            ${title}`,
      ]);
      // One column short, the matched and nearest fix rows stay.
      expect(section(report, width - 1)).toEqual([
        `  high      ${name}@1.0.0  GHSA-edge`,
        `            ${title}`,
        "            matched         <2.0.0",
        "            nearest fix     2.0.0",
      ]);
    });

    it("names every unfixed range on the headline", () => {
      const report = single("edge-pkg", "Edge title", [
        ">=1.0.0 <1.2.0",
        ">=2.0.0 <2.3.0",
      ]);
      const headline =
        "  high      edge-pkg@1.0.0  GHSA-edge  affected >=1.0.0 <1.2.0, >=2.0.0 <2.3.0, no fix reported";
      const width = measureTerminalWidth(headline);
      expect(section(report, width).slice(0, 2)).toEqual([
        headline,
        "            Edge title",
      ]);
      expect(section(report, width - 1)).toEqual([
        "  high      edge-pkg@1.0.0  GHSA-edge",
        "            Edge title",
        "            matched         >=1.0.0 <1.2.0, >=2.0.0 <2.3.0",
        "            nearest fix     no higher fix reported",
      ]);
    });
  });

  it("lists every compact transitive row on both surfaces", () => {
    const ids = [
      "GHSA-body-mal",
      "GHSA-accept-critical",
      "GHSA-body-high",
      "GHSA-zeta-medium",
      "GHSA-accept-low",
      "GHSA-zeta-low",
    ];
    for (const surface of ["cli", "mcp"] as const) {
      const output = formatPackageVulnerabilitiesTerminal(
        transitiveVulnerabilityFixture(),
        { useColors: false, surface, terminalWidth: 120 },
      );
      // More than five rows: none is hidden behind a verbose hint.
      for (const id of ids) expect(output).toContain(id);
      expect(output).toContain("No score body-parser issue");
      expect(output).not.toContain("more; use verbose=true or format=json");
      expect(output).not.toContain("more; use -v");
    }
  });

  it("wraps mixed-severity breakdowns at narrow widths", () => {
    const output = formatPackageVulnerabilitiesTerminal(
      transitiveVulnerabilityFixture(),
      { useColors: false, surface: "mcp", terminalWidth: 20 },
    );
    const sectionLines = output
      .slice(output.indexOf("Resolved dependencies"))
      .split("\n");
    const breakdownLines = sectionLines.filter((line) =>
      /^ {2}\d+ (?:MALWARE|critical|high|medium|low|unrated)(?: |$)/.test(line),
    );
    expect(breakdownLines.length).toBeGreaterThan(1);
    expect(breakdownLines.every((line) => line.length <= 20)).toBe(true);
  });

  it("shows every transitive occurrence and verbose fixes, aliases, and missing-fix evidence", () => {
    const output = formatPackageVulnerabilitiesTerminal(
      transitiveVulnerabilityFixture(),
      { useColors: false, verbose: true, terminalWidth: 120 },
    );
    expect(output).toContain("GHSA-zeta-low");
    expect(output).toContain("CVE-shared");
    const highBlockStart = output.indexOf("GHSA-body-high");
    const highBlockEnd = output.indexOf("  medium", highBlockStart);
    const highBlock = output.slice(highBlockStart, highBlockEnd);
    expect(highBlock).toContain("higher fixes    1.20.3, 2.0.0");
    expect(highBlock.indexOf("matched")).toBeLessThan(
      highBlock.indexOf("nearest fix"),
    );
    expect(highBlock.indexOf("nearest fix")).toBeLessThan(
      highBlock.indexOf("higher fixes"),
    );
    expect(highBlock.indexOf("higher fixes")).toBeLessThan(
      highBlock.indexOf("aliases"),
    );
    expect(output).toContain("no higher fix reported");
    expect(output).not.toContain("+2 more; use -v");
  });

  it("omits a singleton higher fix that repeats the nearest fix", () => {
    const fixture = transitiveVulnerabilityFixture();
    const audit = fixture.transitive;
    const sourcePackage = audit?.packages[0];
    const sourceOccurrence = sourcePackage?.occurrences[0];
    if (!audit || !sourcePackage || !sourceOccurrence) {
      throw new Error("fixture missing singleton transitive occurrence");
    }
    const occurrence = structuredClone(sourceOccurrence);
    occurrence.fixVersionsAboveResolved = ["2.1.0"];
    occurrence.nearestFixedVersion = "2.1.0";
    fixture.transitive = {
      ...audit,
      packageCount: 1,
      occurrenceCount: 1,
      packages: [
        {
          ...sourcePackage,
          occurrenceCount: 1,
          occurrences: [occurrence],
        },
      ],
    };

    const output = formatPackageVulnerabilitiesTerminal(fixture, {
      useColors: false,
      verbose: true,
      terminalWidth: 120,
    });
    expect(output).toContain("nearest fix     2.1.0");
    expect(output).not.toContain("higher fixes");
  });

  it("retains multiple higher fixes beyond the nearest fix", () => {
    const fixture = transitiveVulnerabilityFixture();
    const audit = fixture.transitive;
    const sourcePackage = audit?.packages[0];
    const sourceOccurrence = sourcePackage?.occurrences[0];
    if (!audit || !sourcePackage || !sourceOccurrence) {
      throw new Error("fixture missing multi-candidate transitive occurrence");
    }
    const occurrence = structuredClone(sourceOccurrence);
    occurrence.fixVersionsAboveResolved = ["2.1.0", "3.0.0"];
    occurrence.nearestFixedVersion = "2.1.0";
    fixture.transitive = {
      ...audit,
      packageCount: 1,
      occurrenceCount: 1,
      packages: [
        {
          ...sourcePackage,
          occurrenceCount: 1,
          occurrences: [occurrence],
        },
      ],
    };

    const output = formatPackageVulnerabilitiesTerminal(fixture, {
      useColors: false,
      verbose: true,
      terminalWidth: 120,
    });
    expect(output).toContain("nearest fix     2.1.0");
    expect(output).toContain("higher fixes    2.1.0, 3.0.0");
  });

  it("renders aligned verbose non-affecting advisory evidence", () => {
    const fixture = transitiveVulnerabilityFixture();
    const sourceOccurrence = fixture.transitive?.packages[1]?.occurrences[1];
    if (!sourceOccurrence) throw new Error("fixture missing occurrence");
    const historical = structuredClone(sourceOccurrence);
    historical.affectsResolvedVersion = false;
    historical.matchedAffectedVersionRanges = [];
    historical.fixVersionsAboveResolved = [];
    delete historical.nearestFixedVersion;
    historical.advisory.affectedVersionRanges = [">= 1.0.0, < 1.20.3"];
    historical.advisory.fixedInVersions = ["1.20.3", "2.0.0"];
    historical.advisory.aliases = ["CVE-history", "GHSA-history"];
    fixture.transitive = {
      affectedCount: 0,
      nonAffectingCount: 1,
      unknownCount: 0,
      totalCount: 1,
      advisoryScope: "ALL",
      totalPackagesAnalyzed: 49,
      packageCount: 1,
      occurrenceCount: 1,
      packages: [
        {
          affectedCount: 0,
          nonAffectingCount: 1,
          unknownCount: 0,
          totalCount: 1,
          registry: "NPM",
          name: "body-parser",
          occurrenceCount: 1,
          occurrences: [historical],
        },
      ],
    };

    const output = formatPackageVulnerabilitiesTerminal(fixture, {
      verbose: true,
      useColors: false,
      terminalWidth: 120,
    });
    const lines = output.split("\n");
    const headlineIndex = lines.findIndex((line) =>
      line.includes("body-parser@1.19.0  [non-affecting]"),
    );
    expect(headlineIndex).toBeGreaterThan(-1);
    const historicalLines = lines
      .slice(headlineIndex + 1)
      .filter((line) => line.startsWith(" "));
    // Dependency titles take their own row under the coordinate too.
    expect(lines[headlineIndex]).not.toContain("High body-parser issue");
    expect(historicalLines).toEqual([
      "            High body-parser issue",
      "            advisory ranges >= 1.0.0, < 1.20.3",
      "            advisory fixes  1.20.3, 2.0.0",
      "            aliases         CVE-history, GHSA-history",
    ]);
    expect(historicalLines.join("\n")).not.toContain("matched");
    expect(historicalLines.join("\n")).not.toContain("nearest fix");
    expect(historicalLines.join("\n")).not.toContain("higher fixes");
    expect(historicalLines.join("\n")).not.toContain("no higher fix reported");
  });

  it("states transitive withdrawn-advisory semantics once", () => {
    const output = formatPackageVulnerabilitiesTerminal(
      transitiveVulnerabilityFixture(),
      {
        useColors: false,
        filter: { includeWithdrawn: true },
        terminalWidth: 120,
      },
    );
    expect(output).toContain("Filter  include withdrawn");
    expect(output).toContain(
      "Dependency analysis excludes withdrawn advisories.",
    );
    expect(
      output.match(/Dependency analysis excludes withdrawn advisories\./g),
    ).toHaveLength(1);
  });

  it("sorts flattened transitive rows by risk then stable package identity", () => {
    const output = formatPackageVulnerabilitiesTerminal(
      transitiveVulnerabilityFixture(),
      { useColors: false, verbose: true, terminalWidth: 120 },
    );
    const ordered = [
      "GHSA-body-mal",
      "GHSA-accept-critical",
      "GHSA-body-high",
      "GHSA-zeta-medium",
      "GHSA-accept-low",
      "GHSA-zeta-low",
      "CVE-unrated",
    ];
    const positions = ordered.map((id) => output.indexOf(id));
    expect(positions.every((position) => position >= 0)).toBe(true);
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
  });

  it("aligns transitive detail hierarchy across terminal widths", () => {
    const fixture = transitiveVulnerabilityFixture();
    const coordinateIndent = "  ".length + "critical".length + "  ".length;
    const valueIndent = coordinateIndent + "advisory ranges".length + 1;
    fixture.transitive = {
      affectedCount: 1,
      nonAffectingCount: 0,
      unknownCount: 0,
      totalCount: 1,
      advisoryScope: "AFFECTED",
      totalPackagesAnalyzed: 1,
      packageCount: 1,
      occurrenceCount: 1,
      packages: [
        {
          affectedCount: 1,
          nonAffectingCount: 0,
          unknownCount: 0,
          totalCount: 1,
          registry: "NPM",
          name: "x",
          occurrenceCount: 1,
          occurrences: [
            {
              version: "1",
              affectsResolvedVersion: true,
              matchedAffectedVersionRanges: Array.from(
                { length: 11 },
                (_, index) => `range-${index + 1}`,
              ),
              fixVersionsAboveResolved: Array.from(
                { length: 11 },
                (_, index) => `fix-${index + 1}`,
              ),
              nearestFixedVersion: "2",
              advisory: {
                osvId: "A",
                summary:
                  "summary-one summary-two summary-three summary-four summary-five summary-six summary-seven summary-eight summary-nine summary-ten summary-eleven summary-twelve",
                severityScore: 8,
              },
            },
          ],
        },
      ],
    };
    for (const width of [20, 40, 80, 120]) {
      const output = formatPackageVulnerabilitiesTerminal(fixture, {
        useColors: false,
        verbose: true,
        terminalWidth: width,
      });
      const section = output.slice(output.indexOf("Resolved dependencies"));
      const [heading, ...sectionLines] = section.split("\n");
      expect(heading).toBe("Resolved dependencies");
      const detailLines = sectionLines.filter((line) =>
        /^( +)(?:matched|nearest fix|higher fixes|aliases)\s/.test(line),
      );
      expect(detailLines.length).toBeGreaterThan(0);
      expect(
        detailLines.every((line) =>
          line.startsWith(" ".repeat(coordinateIndent)),
        ),
      ).toBe(true);

      const wrappedValueLines = sectionLines.filter(
        (line) =>
          line.startsWith(" ".repeat(valueIndent)) &&
          /(?:range-|fix-)/.test(line),
      );
      expect(wrappedValueLines.length).toBeGreaterThan(0);
      expect(
        wrappedValueLines.every((line) =>
          line.startsWith(" ".repeat(valueIndent)),
        ),
      ).toBe(true);

      const wrappedSummaryLines = sectionLines.filter((line) =>
        line.startsWith(`${" ".repeat(coordinateIndent)}summary-`),
      );
      expect(wrappedSummaryLines.length).toBeGreaterThan(0);
      expect(
        wrappedSummaryLines.every((line) =>
          line.startsWith(" ".repeat(coordinateIndent)),
        ),
      ).toBe(true);

      if (width >= 40) {
        expect(sectionLines.every((line) => line.length <= width)).toBe(true);
      } else {
        expect(sectionLines.some((line) => line.length > width)).toBe(true);
        expect(
          sectionLines.some((line) =>
            line.startsWith(" ".repeat(coordinateIndent)),
          ),
        ).toBe(true);
      }
    }
  });

  it("does not split atomic coordinates, advisory IDs, or URLs", () => {
    const fixture = transitiveVulnerabilityFixture();
    const firstPackage = fixture.transitive?.packages[0];
    const firstOccurrence = firstPackage?.occurrences[0];
    if (!firstPackage || !firstOccurrence) {
      throw new Error("fixture missing atomic transitive occurrence");
    }
    firstPackage.name = "package-with-a-long-coordinate";
    firstOccurrence.version = "123456789.0.0";
    firstOccurrence.advisory.osvId =
      "GHSA-very-long-advisory-identity-123456789";
    firstOccurrence.advisory.summary =
      "See https://example.com/advisories/very-long-advisory-reference";
    const output = formatPackageVulnerabilitiesTerminal(fixture, {
      useColors: false,
      verbose: true,
      terminalWidth: 20,
    });
    expect(output).toContain("package-with-a-long-coordinate@123456789.0.0");
    expect(output).toContain("GHSA-very-long-advisory-identity-123456789");
    expect(output).toContain(
      "https://example.com/advisories/very-long-advisory-reference",
    );
  });

  it("keeps color and no-color words identical and preserves Unicode", () => {
    const fixture = transitiveVulnerabilityFixture();
    const firstPackage = fixture.transitive?.packages[0];
    if (!firstPackage) throw new Error("fixture missing Unicode package");
    firstPackage.name = "zéta-日本";
    const plain = formatPackageVulnerabilitiesTerminal(fixture, {
      useColors: false,
      verbose: true,
      terminalWidth: 120,
    });
    const colored = formatPackageVulnerabilitiesTerminal(fixture, {
      useColors: true,
      verbose: true,
      terminalWidth: 120,
    });
    expect(colored).toContain("\u001b[");
    expect(stripAnsi(colored)).toBe(plain);
    expect(plain).toContain("zéta-日本@2.0.0");
  });

  it("sanitizes direct and transitive display fields while JSON retains source strings", () => {
    const fixture = transitiveVulnerabilityFixture();
    fixture.package.name = "express\u001b[31m";
    fixture.package.version = "5.2.1\u001b]0;owned\u0007";
    fixture.security = {
      affectedVulnerabilityCount: 1,
      nonAffectingVulnerabilityCount: 0,
      allVulnerabilityCount: 1,
      currentVersionAffected: true,
      ...verifiedPaths("6.0.0\u001bM"),
      vulnerabilities: [
        {
          osvId: "GHSA-direct\u001b[31m",
          aliases: ["CVE-direct\u009b"],
          summary: "direct\nsummary\u0007",
          severityScore: 7.5,
          affectedVersionRanges: [">= 5.0.0\u001b[31m, < 6.0.0"],
          affectedVersionRangesCount: 1,
          affectedVersionRangesTruncated: false,
          fixedInVersions: ["6.0.0\u001b]8;;evil\u0007"],
          publishedAt: "2024-01-01T00:00:00Z",
          modifiedAt: "2024-01-02T00:00:00Z",
          affectsInspectedVersion: true,
          matchedAffectedVersionRanges: [],
          duplicateIds: [],
        },
      ],
    };
    const transitivePackage = fixture.transitive?.packages[0];
    const transitiveOccurrence = transitivePackage?.occurrences[0];
    if (!transitivePackage || !transitiveOccurrence) {
      throw new Error("fixture missing hostile transitive occurrence");
    }
    transitivePackage.name = "dep\u0080";
    transitiveOccurrence.version = "2.0.0\u001b8";
    transitiveOccurrence.matchedAffectedVersionRanges = ["< 2.1.0\u0000"];
    transitiveOccurrence.fixVersionsAboveResolved = ["2.1.0\u001b[32m"];
    transitiveOccurrence.nearestFixedVersion = "2.1.0\u009f";
    transitiveOccurrence.advisory.osvId = "GHSA-transitive\u001b]0;x\u0007";
    transitiveOccurrence.advisory.aliases = ["CVE-transitive\u0007"];
    transitiveOccurrence.advisory.summary = "transitive\tadvisory\u001bM";

    const requestedVersion = "5.0.0\u0007";
    const filter = {
      minSeverity: "high\u001b[31m" as "high",
      includeWithdrawn: true as const,
    };
    const payload = buildPackageVulnerabilitiesSuccessPayload(fixture, {
      requestedVersion,
      filter,
    });
    expect(payload.name).toBe(fixture.package.name);
    expect(payload.version).toBe(fixture.package.version);
    expect(payload.advisories?.[0]?.id).toBe("GHSA-direct\u001b[31m");
    expect(payload.advisories?.[0]?.summary).toBe("direct\nsummary\u0007");
    const hostilePackage = payload.transitive?.packages.find(
      (pkg) => pkg.name === "dep\u0080",
    );
    expect(hostilePackage?.name).toBe("dep\u0080");
    expect(hostilePackage?.occurrences[0]?.id).toBe(
      "GHSA-transitive\u001b]0;x\u0007",
    );

    const output = formatPackageVulnerabilitiesTerminal(fixture, {
      requestedVersion,
      filter,
      useColors: false,
      verbose: true,
      terminalWidth: 120,
    });
    const withoutLineBreaks = output.replace(/\n/g, "");
    expect(containsTerminalControl(withoutLineBreaks)).toBe(false);
    expect(output).toContain("direct summary");
    expect(output).toContain("dep@2.0.0");
    expect(output).toContain("CVE-transitive");
    expect(output).toContain("Filter  severity >= high");
    expect(output).toContain("(requested 5.0.0)");
  });

  it("sanitizes non-affecting advisory-wide details", () => {
    const fixture = transitiveVulnerabilityFixture();
    const sourceOccurrence = fixture.transitive?.packages[1]?.occurrences[1];
    if (!sourceOccurrence)
      throw new Error("fixture missing historical occurrence");
    sourceOccurrence.affectsResolvedVersion = false;
    sourceOccurrence.matchedAffectedVersionRanges = [];
    sourceOccurrence.fixVersionsAboveResolved = [];
    delete sourceOccurrence.nearestFixedVersion;
    const advisoryRanges = [">= 1.0.0, < 1.20.3\u001b[31m", "< 2.0.0\u009b"];
    const advisoryFixes = ["1.20.3\u001b]8;;evil\u0007", "2.0.0\u0007"];
    sourceOccurrence.advisory.affectedVersionRanges = advisoryRanges;
    sourceOccurrence.advisory.fixedInVersions = advisoryFixes;

    const payload = buildPackageVulnerabilitiesSuccessPayload(fixture);
    const jsonPayload = JSON.parse(JSON.stringify(payload)) as typeof payload;
    const projectedOccurrence = jsonPayload.transitive?.packages
      .find((pkg) => pkg.name === "body-parser")
      ?.occurrences.find((occurrence) => occurrence.id === "GHSA-body-high");
    expect(projectedOccurrence?.affectedRanges).toEqual(advisoryRanges);
    expect(projectedOccurrence?.fixedIn).toEqual(advisoryFixes);

    const output = formatPackageVulnerabilitiesTerminal(fixture, {
      useColors: false,
      verbose: true,
      terminalWidth: 120,
    });
    expect(output).toContain("advisory ranges >= 1.0.0, < 1.20.3");
    expect(output).toContain("advisory fixes  1.20.3, 2.0.0");
    const withoutLineBreaks = output.replace(/\n/g, "");
    expect(containsTerminalControl(withoutLineBreaks)).toBe(false);
    expect(output).not.toContain("\u001b");
    expect(output).not.toContain("\u009b");
    expect(output).not.toContain("\u0007");
    expect(output).not.toContain("evil");
  });

  it("renders zero-vulns with a summary and scope totals", () => {
    const output = formatPackageVulnerabilitiesTerminal(zeroVulnsFixture(), {
      useColors: false,
    });
    expect(output).toBe(
      "clean @ 1.0.0 | npm\nNo known advisories affect this version.\nSource coverage and feed freshness unavailable.\n",
    );
  });

  it("renders historical package advisories without marking the version vulnerable", () => {
    const fixture = zeroVulnsFixture();
    if (fixture.security) {
      fixture.security.nonAffectingVulnerabilityCount = 2;
      fixture.security.allVulnerabilityCount = 2;
    }
    const output = formatPackageVulnerabilitiesTerminal(fixture, {
      useColors: false,
    });
    expect(output).toBe(
      "clean @ 1.0.0 | npm\nNo known advisories affect this version (2 advisories do not apply).\nSource coverage and feed freshness unavailable.\n",
    );
  });

  it("uses singular grammar for one non-affecting advisory", () => {
    const fixture = zeroVulnsFixture();
    if (fixture.security) {
      fixture.security.nonAffectingVulnerabilityCount = 1;
      fixture.security.allVulnerabilityCount = 1;
    }
    const output = formatPackageVulnerabilitiesTerminal(fixture, {
      useColors: false,
    });
    expect(output).toBe(
      "clean @ 1.0.0 | npm\nNo known advisories affect this version (1 advisory does not apply).\nSource coverage and feed freshness unavailable.\n",
    );
  });

  it("renders filtered zero-vulns with filter context", () => {
    const output = formatPackageVulnerabilitiesTerminal(zeroVulnsFixture(), {
      useColors: false,
      filter: { minSeverity: "high" },
    });
    expect(output).toBe(
      "clean @ 1.0.0 | npm\nFilter  severity >= high\nNo finding matches the severity filter.\nLower --severity to see lower ratings, or omit it to include unrated findings.\n",
    );
  });

  it("renders selected non-affecting advisory rows under non-affecting scope", () => {
    const fixture = zeroVulnsFixture();
    if (fixture.security) {
      fixture.security.nonAffectingVulnerabilityCount = 1;
      fixture.security.allVulnerabilityCount = 1;
      fixture.security.vulnerabilities = [
        {
          osvId: "GHSA-old-old-old",
          summary: "Old vulnerable range",
          severityScore: 6.1,
          affectedVersionRanges: ["< 1.0.0"],
          affectedVersionRangesCount: 1,
          affectedVersionRangesTruncated: false,
          fixedInVersions: ["1.0.0"],
          publishedAt: "2024-01-01T00:00:00Z",
          affectsInspectedVersion: false,
          matchedAffectedVersionRanges: [],
          duplicateIds: [],
        },
      ];
    }
    const output = formatPackageVulnerabilitiesTerminal(fixture, {
      useColors: false,
      filter: { advisoryScope: "non_affecting" },
    });
    expect(output).toContain("Scope   non-affecting advisories only");
    expect(output.replace(/\s+/g, " ")).toContain(
      "No known advisories affect this version; non-affecting advisories are listed below.",
    );
    expect(output).toContain("GHSA-old-old-old");
    expect(output).toContain("affected < 1.0.0");
  });

  it("renders default terminal block with header, summary, breakdown, advisories, footer", () => {
    const output = formatPackageVulnerabilitiesTerminal(
      defaultVulnerabilityReport,
      { useColors: false, verbose: true },
    );
    expect(output).toContain("express @ 4.18.0 | npm");
    expect(output).toContain("6 advisories affect this version");
    expect(output).toContain("MALWARE");
    expect(output).toContain("GHSA-mmmm-mmmm-mmmm");
    expect(output).toContain("Upgrade to 4.18.2 fixes all 6 advisories.");
  });

  it("shows MALWARE | crit combined label for malicious + severe advisory", () => {
    const fixture = cloneFixture();
    if (fixture.security?.vulnerabilities?.[0]) {
      fixture.security.vulnerabilities[0].severityScore = 9.5;
    }
    const output = formatPackageVulnerabilitiesTerminal(fixture, {
      useColors: false,
    });
    expect(output).toContain("MALWARE | critical");
  });

  it("gives the severity of a single advisory in the opening", () => {
    const fixture = cloneFixture();
    if (fixture.security) {
      fixture.security.affectedVulnerabilityCount = 1;
      fixture.security.allVulnerabilityCount = 1;
      fixture.security.vulnerabilities =
        fixture.security.vulnerabilities?.slice(2, 3) ?? []; // keep one high CVE
    }
    const output = formatPackageVulnerabilitiesTerminal(fixture, {
      useColors: false,
    });
    expect(output).toContain("1 advisory affects this version");
    expect(output).toContain("affects this version (1 high).");
  });

  it("appends (requested X) line when requestedVersion fires", () => {
    const output = formatPackageVulnerabilitiesTerminal(
      defaultVulnerabilityReport,
      { useColors: false, requestedVersion: "4.17" },
    );
    expect(output).toContain("(requested 4.17)");
  });

  it("appends (requested vX.Y.Z) line when caller used a `v`-prefixed form (tag ≠ version)", () => {
    const output = formatPackageVulnerabilitiesTerminal(
      defaultVulnerabilityReport,
      { useColors: false, requestedVersion: "v4.18.0" },
    );
    expect(output).toContain("(requested v4.18.0)");
  });

  it.each([
    { paths: ["3.3.10"], cli: "'3.3.10'", mcp: '"3.3.10"' },
    { paths: ["4.20.0", "5.0.0"], cli: "'4.20.0'", mcp: '"4.20.0"' },
    // The backend's order decides, also between versions it calls older.
    {
      paths: ["5.0.0-rc.1", "4.0.0"],
      cli: "'5.0.0-rc.1'",
      mcp: '"5.0.0-rc.1"',
    },
    { paths: [], cli: "TARGET", mcp: '"TARGET"' },
    { paths: [`3'rc"1`], cli: `'3'"'"'rc"1'`, mcp: String.raw`"3'rc\"1"` },
  ])("formats the upgrade-review target for $paths", ({ paths, cli, mcp }) => {
    const report = cloneFixture();
    if (report.security) report.security.upgradePaths = [...paths];
    for (const surface of ["cli", "mcp"] as const) {
      const text = formatPackageVulnerabilitiesTerminal(report, {
        surface,
        useColors: false,
        terminalWidth: 48,
      });
      expect(text).toContain(
        surface === "cli"
          ? `githits pkg upgrade-review 'npm:express@4.18.0' --to ${cli}`
          : `target_version=${mcp}`,
      );
    }
  });

  it("names every verified version, and calls an older one a downgrade", () => {
    const fixture = cloneFixture();
    if (fixture.security) {
      Object.assign(
        fixture.security,
        verifiedPaths(
          { version: "5.0.0-rc.1", prerelease: true },
          { version: "4.17.4", direction: "DOWNGRADE" },
        ),
      );
    }
    const output = formatPackageVulnerabilitiesTerminal(fixture, {
      useColors: false,
    });
    expect(output).toContain(
      "Prerelease 5.0.0-rc.1 fixes all 6 advisories; downgrade to 4.17.4 fixes them\ntoo; no newer stable release is verified.",
    );
  });

  it("says that no upgrade is confirmed when no paths", () => {
    const fixture = cloneFixture();
    if (fixture.security) Object.assign(fixture.security, verifiedPaths());
    const output = formatPackageVulnerabilitiesTerminal(fixture, {
      useColors: false,
    });
    expect(output).toContain("No upgrade is confirmed to fix them.");
  });

  it("verbose adds aliases, severity, published/modified rows where applicable", () => {
    const output = formatPackageVulnerabilitiesTerminal(
      defaultVulnerabilityReport,
      { useColors: false, verbose: true },
    );
    expect(output).toContain("aliases");
    expect(output).toContain("CVE-2024-5678, CVE-2024-5679");
    expect(output).toContain("severity");
    expect(output).toContain("7.5 (CVSS)");
    expect(output).toContain("modified");
    expect(output).toContain("2024-04-02");
    expect(output).toContain("malicious");
  });

  it("no-color output contains no ANSI escape sequences", () => {
    const output = formatPackageVulnerabilitiesTerminal(
      defaultVulnerabilityReport,
      { useColors: false, verbose: true },
    );
    expect(output).not.toContain("\x1b[");
  });

  it("severity counts include the unrated so the sum reconciles with total", () => {
    const output = formatPackageVulnerabilitiesTerminal(
      defaultVulnerabilityReport,
      { useColors: false, verbose: true },
    );
    // Fixture has 6 advisories: 1 malware, 1 crit, 1 high, 1 medium, 1 low,
    // 1 unrated. The opening must enumerate all six to match the total.
    expect(output.replace(/\s+/g, " ")).toContain(
      "(1 malware, 1 critical, 1 high, 1 medium, 1 low, 1 unrated).",
    );
  });

  it("truncates long affected-range lists in compact mode with a +N more hint", () => {
    const fixture = fewFindings();
    const advisory = fixture.security?.vulnerabilities?.[1]; // GHSA-cccc critical
    if (advisory) {
      advisory.affectedVersionRanges = [
        "==1.0.0",
        "==1.0.1",
        "==1.0.2",
        "==1.0.3",
        "==1.0.4",
        "==1.0.5",
        "==1.0.6",
      ];
    }
    const output = formatPackageVulnerabilitiesTerminal(fixture, {
      useColors: false,
    });
    // First 4 ranges shown; the remaining 3 collapse into the hint.
    expect(output).toContain(
      "affected ==1.0.0, ==1.0.1, ==1.0.2, ==1.0.3, ... (+3 more; use -v)",
    );
    expect(output).not.toContain("==1.0.4,");
  });

  it("surfaces backend-truncated affected ranges in compact output", () => {
    const fixture = fewFindings();
    const advisory = fixture.security?.vulnerabilities?.[1];
    if (advisory) {
      advisory.affectedVersionRanges = ["==1.0.0", "==1.0.1"];
      advisory.affectedVersionRangesCount = 5;
      advisory.affectedVersionRangesTruncated = true;
    }
    const output = formatPackageVulnerabilitiesTerminal(fixture, {
      useColors: false,
    });
    expect(output).toContain(
      "affected ==1.0.0, ==1.0.1, ... (+3 ranges omitted by service)",
    );
  });

  it("verbose mode shows every affected range without truncation", () => {
    const fixture = cloneFixture();
    const advisory = fixture.security?.vulnerabilities?.[1];
    if (advisory) {
      advisory.affectedVersionRanges = [
        "==1.0.0",
        "==1.0.1",
        "==1.0.2",
        "==1.0.3",
        "==1.0.4",
        "==1.0.5",
      ];
    }
    const output = formatPackageVulnerabilitiesTerminal(fixture, {
      useColors: false,
      verbose: true,
    });
    expect(output).toContain("==1.0.4, ==1.0.5");
    expect(output).not.toContain("+2 more");
  });

  it("lists many findings as rows with their fix and leaves ranges and links to verbose", () => {
    const fixture = cloneFixture();
    for (const surface of ["cli", "mcp"] as const) {
      const lines = formatPackageVulnerabilitiesTerminal(fixture, {
        useColors: false,
        surface,
        requestedVersion: "4.18.0",
      }).split("\n");
      const critical = lines.findIndex((line) =>
        line.includes("GHSA-cccc-cccc-cccc"),
      );
      expect(lines[critical]).toMatch(
        /^ {2}critical +GHSA-cccc-cccc-cccc .*fixed in 4\.18\.2$/,
      );
      expect(lines[critical + 1]).toBe("    RCE via crafted JSON body");
      expect(lines[critical + 2]).toMatch(/^ {2}high +GHSA-xxxx/);
      // Every finding is named; none is hidden below the cap.
      expect(lines.join("\n")).toContain("GHSA-nnnn-nnnn-nnnn");
      expect(lines.join("\n")).not.toContain("not shown");
      // Only the malware row, which has no fix, lists its range.
      expect(
        lines.filter((line) => /^ +(affected|matched) /.test(line)),
      ).toEqual(["    affected >= 4.17.0, < 4.18.1"]);
      expect(lines.join("\n")).not.toContain("Advisory sources");
    }
  });

  it("leads many findings with the fix and the upgrade review", () => {
    const output = formatPackageVulnerabilitiesTerminal(cloneFixture(), {
      useColors: false,
      requestedVersion: "4.18.0",
    });
    const review = output.indexOf("githits pkg upgrade-review");
    expect(
      output.indexOf("Upgrade to 4.18.2 fixes all 6 advisories."),
    ).toBeLessThan(review);
    expect(review).toBeGreaterThan(0);
    expect(review).toBeLessThan(output.indexOf("GHSA-mmmm-mmmm-mmmm"));
  });

  it("offers full source reports with the surface's own details option", () => {
    for (const [surface, option] of [
      ["cli", "--details"],
      ["mcp", "details=true"],
    ] as const) {
      const lines = formatPackageVulnerabilitiesTerminal(cloneFixture(), {
        useColors: false,
        requestedVersion: "4.18.0",
        surface,
      }).split("\n");
      expect(lines.at(-2)).toBe(`Use ${option} for full advisory texts.`);
    }
  });

  it("lists every affecting finding as a row, on both surfaces", () => {
    for (const count of [39, 258]) {
      const fixture = manyFindings(count);
      for (const surface of ["cli", "mcp"] as const) {
        const text = formatPackageVulnerabilitiesTerminal(fixture, {
          useColors: false,
          surface,
          requestedVersion: "4.18.0",
        });
        const rows = text.match(/^ {2}\S+ +GHSA-many-\d+/gm) ?? [];
        expect(rows).toHaveLength(count);
        expect(new Set(rows.map((row) => row.split(/ +/)[2]))).toHaveProperty(
          "size",
          count,
        );
        expect(text).not.toContain("not shown");
        expect(text).not.toMatch(/--verbose lists|verbose=true lists/);
      }
    }
  });

  it("shows the matched range and the missing fix on a row without a fix", () => {
    const render = (terminalWidth: number, surface: "cli" | "mcp" = "cli") =>
      formatPackageVulnerabilitiesTerminal(cloneFixture(), {
        useColors: false,
        requestedVersion: "4.18.0",
        terminalWidth,
        surface,
      }).split("\n");
    for (const surface of ["cli", "mcp"] as const) {
      const wide = render(100, surface);
      const headline = wide.findIndex((line) =>
        line.includes("GHSA-mmmm-mmmm-mmmm"),
      );
      // A bound never stands alone, so it is not read as a fix.
      expect(wide[headline]).toEndWith(
        "  affected >= 4.17.0, < 4.18.1, no fix reported",
      );
      expect(wide[headline + 1]).toBe(
        "    Malicious package impersonating express helper",
      );
    }
    // When the headline has no room, the range and the missing fix get rows.
    const narrow = render(80);
    const row = narrow.findIndex((line) =>
      line.includes("GHSA-mmmm-mmmm-mmmm"),
    );
    expect(narrow.slice(row, row + 4)).toEqual([
      "  MALWARE | critical  GHSA-mmmm-mmmm-mmmm",
      "    Malicious package impersonating express helper",
      "    affected >= 4.17.0, < 4.18.1",
      "    fix      none reported (upper bound only)",
    ]);
    const lines = render(100);
    // A row with a fix names it, without ranges or publisher links.
    const fixed = lines.findIndex((line) =>
      line.includes("GHSA-cccc-cccc-cccc"),
    );
    expect(lines[fixed]).toEndWith("fixed in 4.18.2");
    expect(lines.join("\n")).not.toMatch(/^ +(matched|affected|fix) /m);
    expect(lines.join("\n")).not.toContain("https://");
  });

  it("keeps a finding's analysis rows attached in a long list", () => {
    const fixture = manyFindings(14);
    const last = fixture.security?.vulnerabilities?.at(-1);
    if (!last) throw new Error("fixture finding");
    last.analysis = {
      packageVersion: "4.18.0",
      sourceCommitSha: null,
      sourceCommitUrl: null,
      conclusion: "NOT_AFFECTED",
      reasonCode: "FIX_COMMIT_CONTAINED",
      reason: "The fix commit is in this package version.",
      claims: [],
      conflicts: [],
      openChecks: [],
    } as unknown as NonNullable<typeof last.analysis>;
    const lines = formatPackageVulnerabilitiesTerminal(fixture, {
      useColors: false,
      requestedVersion: "4.18.0",
    }).split("\n");
    const row = lines.findIndex((line) => line.includes("GHSA-many-0013"));
    expect(row).toBeGreaterThan(0);
    expect(lines.slice(row + 1, row + 3)).toContain(
      "    analysis The fix commit is in this package version.",
    );
  });

  it("keeps full blocks for up to three findings", () => {
    const output = formatPackageVulnerabilitiesTerminal(fewFindings(), {
      useColors: false,
      requestedVersion: "4.18.0",
    });
    expect(output).toContain("    fixed in 4.18.2 (source-reported)");
    expect(output).toMatch(/^ {4}fix +none reported/m);
    expect(output).not.toContain("not shown");
  });

  it("verbose mode shows all advisory rows", () => {
    const output = formatPackageVulnerabilitiesTerminal(
      defaultVulnerabilityReport,
      { useColors: false, verbose: true },
    );
    expect(output).not.toContain("not shown");
    expect(output).toContain("GHSA-nnnn-nnnn-nnnn");
  });

  it("echoes filters in the terminal header", () => {
    const output = formatPackageVulnerabilitiesTerminal(
      defaultVulnerabilityReport,
      {
        useColors: false,
        filter: { minSeverity: "high", includeWithdrawn: true },
      },
    );
    expect(output).toContain("Filter  severity >= high");
    expect(output).toContain("Filter  include withdrawn");
  });

  it("pkg_vulns text output is printable ASCII", () => {
    const output = formatPackageVulnerabilitiesTerminal(
      defaultVulnerabilityReport,
      { useColors: false, verbose: true },
    );
    expect(output).not.toMatch(/[·…—–]/);
  });

  it("singular vulnerability noun when total is 1", () => {
    const fixture = cloneFixture();
    if (fixture.security) {
      fixture.security.affectedVulnerabilityCount = 1;
      fixture.security.allVulnerabilityCount = 1;
      fixture.security.vulnerabilities =
        fixture.security.vulnerabilities?.slice(2, 3) ?? [];
    }
    const output = formatPackageVulnerabilitiesTerminal(fixture, {
      useColors: false,
    });
    expect(output).toContain("1 advisory affects this version");
  });
});

describe("compareVersionsAscending — semver-ish display ordering", () => {
  it("orders base versions numerically across major/minor/patch", () => {
    const input = ["4.20.0", "3.11.0", "4.5.0", "5.0.0", "4.19.2"];
    const sorted = input.slice().sort(compareVersionsAscending);
    expect(sorted).toEqual(["3.11.0", "4.5.0", "4.19.2", "4.20.0", "5.0.0"]);
  });

  it("places pre-release suffixes below the matching base version", () => {
    const input = ["4.0.0", "4.0.0-rc1", "4.0.0-alpha.1", "3.11.0"];
    const sorted = input.slice().sort(compareVersionsAscending);
    expect(sorted).toEqual(["3.11.0", "4.0.0-alpha.1", "4.0.0-rc1", "4.0.0"]);
  });

  it("orders Swift v-prefixed versions numerically", () => {
    const input = ["v4.5.0", "v3.11.0", "v3.10.0", "v4.0.0-rc1"];
    const sorted = input.slice().sort(compareVersionsAscending);
    expect(sorted).toEqual(["v3.10.0", "v3.11.0", "v4.0.0-rc1", "v4.5.0"]);
  });

  it("recovers exotic strings via lex fallback without throwing", () => {
    const input = ["abc", "1.2.3", "zzz", "0.1.0"];
    const sorted = input.slice().sort(compareVersionsAscending);
    // Unparseable segments parse to 0, so "abc" and "zzz" both look
    // like 0.0.0 numerically; lex tiebreak gives stable ordering.
    expect(sorted[0]).toBe("abc");
    expect(sorted.includes("1.2.3")).toBe(true);
    expect(sorted.includes("0.1.0")).toBe(true);
  });
});

describe("upgrade paths in JSON", () => {
  it("keeps the backend's versions, order and evidence", () => {
    const fixture = structuredClone(defaultVulnerabilityReport);
    const paths = verifiedPaths(
      { version: "5.0.0-rc.1", prerelease: true },
      { version: "5.0.0.x", prerelease: null, publication: "NOT_CHECKED" },
      {
        version: "3.11.0.a",
        direction: "DOWNGRADE",
        sourceNamedVersion: "3.11.0.b",
      },
      { version: "4.5.0", direction: "DOWNGRADE" },
    );
    Object.assign(fixture.security ?? {}, paths);
    expect(buildPackageVulnerabilitiesSuccessPayload(fixture)).toMatchObject({
      ...paths,
      upgradePathsStatus: "candidates_only",
    });
  });

  it("omits the evidence when the service gives none", () => {
    const fixture = structuredClone(defaultVulnerabilityReport);
    if (fixture.security) delete fixture.security.upgradePathDetails;
    const payload = buildPackageVulnerabilitiesSuccessPayload(fixture);
    expect(payload.upgradePaths).toEqual(["4.18.2"]);
    expect(payload).not.toHaveProperty("upgradePathDetails");
  });
});

describe("placeholder summary stripping", () => {
  it("drops literal 'No summary available' from JSON and terminal output", () => {
    const fixture = structuredClone(defaultVulnerabilityReport);
    const target = fixture.security?.vulnerabilities?.find(
      (v) => v.osvId === "GHSA-nnnn-nnnn-nnnn",
    );
    if (target) target.summary = "No summary available";
    const payload = buildPackageVulnerabilitiesSuccessPayload(fixture);
    const lean = payload.advisories?.find(
      (a) => a.id === "GHSA-nnnn-nnnn-nnnn",
    );
    expect(lean?.summary).toBeUndefined();

    const terminal = formatPackageVulnerabilitiesTerminal(fixture, {
      useColors: false,
    });
    expect(terminal).not.toContain("No summary available");
  });

  it("preserves real summaries (only the placeholder is stripped)", () => {
    const payload = buildPackageVulnerabilitiesSuccessPayload(
      defaultVulnerabilityReport,
    );
    const lean = payload.advisories?.find(
      (a) => a.id === "GHSA-cccc-cccc-cccc",
    );
    expect(lean?.summary).toBe("RCE via crafted JSON body");
  });
});

describe("unrated severity column", () => {
  it("fills the severity gutter for null-CVSS non-malicious advisories", () => {
    const output = formatPackageVulnerabilitiesTerminal(
      defaultVulnerabilityReport,
      { useColors: false, verbose: true },
    );
    // The fixture's null-severity advisory (GHSA-nnnn) used to render
    // with a blank severity column. It now reads "unrated", matching
    // the header-breakdown vocabulary.
    expect(output).toMatch(/unrated\s+GHSA-nnnn-nnnn-nnnn/);
  });
});

describe("advisory detail rows wrap at narrow widths", () => {
  function narrowFixture(): VulnerabilityReport {
    const fixture = fewFindings();
    const advisory = fixture.security?.vulnerabilities?.[1];
    if (advisory) {
      advisory.fixedInVersions = ["4.18.2", "5.0.0-beta.1", "5.0.1"];
      advisory.aliases = ["CVE-2024-4242", "CVE-2024-4243", "CVE-2024-4244"];
    }
    return fixture;
  }

  it("hangs wrapped fixes under the value column in compact text", () => {
    const lines = formatPackageVulnerabilitiesTerminal(narrowFixture(), {
      useColors: false,
      terminalWidth: 40,
    }).split("\n");
    const fixed = lines.findIndex((line) =>
      line.startsWith("    fixed in 4.18.2"),
    );
    expect(lines.slice(fixed, fixed + 2)).toEqual([
      "    fixed in 4.18.2, 5.0.0-beta.1",
      "             5.0.1 (source-reported)",
    ]);
  });

  it("hangs wrapped fixes and aliases under the value column in verbose text", () => {
    const lines = formatPackageVulnerabilitiesTerminal(narrowFixture(), {
      useColors: false,
      verbose: true,
      terminalWidth: 40,
    }).split("\n");
    const fixed = lines.findIndex((line) =>
      line.startsWith("    fixed in     4.18.2"),
    );
    expect(lines.slice(fixed, fixed + 2)).toEqual([
      "    fixed in     4.18.2, 5.0.0-beta.1",
      "                 5.0.1 (source-reported)",
    ]);
    const aliases = lines.findIndex((line) =>
      line.startsWith("    aliases      CVE-2024-4242"),
    );
    expect(lines.slice(aliases, aliases + 3)).toEqual([
      "    aliases      CVE-2024-4242",
      "                 CVE-2024-4243",
      "                 CVE-2024-4244",
    ]);
  });
});

it("wraps coloured and plain detail rows at the same place", () => {
  const fixture = fewFindings();
  const advisory = fixture.security?.vulnerabilities?.[1];
  if (advisory) {
    advisory.affectedVersionRanges = ["<1", "<2", "<3", "<4", "<5", "<6"];
    advisory.affectedVersionRangesCount = 6;
  }
  const render = (useColors: boolean) =>
    formatPackageVulnerabilitiesTerminal(fixture, {
      useColors,
      terminalWidth: 50,
    });
  const plain = render(false);
  expect(plain).toContain(
    "    affected <1, <2, <3, <4, ... (+2 more; use -v)\n",
  );
  expect(stripAnsi(render(true))).toBe(plain);
});

describe("affected-range cap adapts to terminal width", () => {
  function buildManyRangesFixture(rangeCount: number): VulnerabilityReport {
    const fixture = fewFindings();
    const advisory = fixture.security?.vulnerabilities?.[1]; // critical CVE
    if (advisory) {
      advisory.affectedVersionRanges = Array.from(
        { length: rangeCount },
        (_, i) => `==1.${i}.0`,
      );
    }
    return fixture;
  }

  it("narrow terminal (≤119 cols) caps at 4 ranges", () => {
    const output = formatPackageVulnerabilitiesTerminal(
      buildManyRangesFixture(10),
      { useColors: false, terminalWidth: 80 },
    );
    expect(output).toContain("==1.0.0, ==1.1.0, ==1.2.0, ==1.3.0, ...");
    expect(output).toContain("(+6 more; use -v)");
    expect(output).not.toContain("==1.4.0");
  });

  it("wide terminal (120–159 cols) caps at 6 ranges", () => {
    const output = formatPackageVulnerabilitiesTerminal(
      buildManyRangesFixture(10),
      { useColors: false, terminalWidth: 120 },
    );
    expect(output).toContain(
      "==1.0.0, ==1.1.0, ==1.2.0, ==1.3.0, ==1.4.0, ==1.5.0",
    );
    expect(output).toContain("(+4 more; use -v)");
  });

  it("ultrawide terminal (≥160 cols) caps at 8 ranges", () => {
    const output = formatPackageVulnerabilitiesTerminal(
      buildManyRangesFixture(10),
      { useColors: false, terminalWidth: 160 },
    );
    expect(output).toContain("(+2 more; use -v)");
    expect(output).not.toContain("(+4 more");
  });
});

describe("direct assessment evidence", () => {
  function unknownFixture(): VulnerabilityReport {
    const report = zeroVulnsFixture();
    Object.assign(report.security!, {
      unknownVulnerabilityCount: 2,
      assessmentStatus: "UNKNOWN",
      nonAffectingVulnerabilityCount: 1,
      allVulnerabilityCount: 3,
      vulnerabilities: [
        {
          osvId: "OSV-unknown",
          affectsInspectedVersion: false,
          assessmentStatus: "UNKNOWN",
          assessmentReasons: [
            "INVALID_RANGE",
            "MISSING_RANGES",
            "FUTURE_REASON",
          ],
        },
      ],
    });
    return report;
  }
  it("preserves the four counts and raw assessment values in JSON", () => {
    const payload = JSON.parse(
      JSON.stringify(
        buildPackageVulnerabilitiesSuccessPayload(unknownFixture()),
      ),
    );
    expect(payload.summary).toMatchObject({
      total: 0,
      affectedVulnerabilityCount: 0,
      nonAffectingVulnerabilityCount: 1,
      unknownVulnerabilityCount: 2,
      allVulnerabilityCount: 3,
      assessmentStatus: "UNKNOWN",
    });
    expect(payload.advisories[0]).toMatchObject({
      assessmentStatus: "UNKNOWN",
      assessmentReasons: ["INVALID_RANGE", "MISSING_RANGES", "FUTURE_REASON"],
      affectsInspectedVersion: false,
    });
  });
  for (const surface of ["cli", "mcp"] as const) {
    it(`shows actionable uncertainty on ${surface}, even with affected advisories`, () => {
      const report = unknownFixture();
      Object.assign(report.security!, {
        affectedVulnerabilityCount: 1,
        allVulnerabilityCount: 4,
        assessmentStatus: "AFFECTED",
      });
      const text = formatPackageVulnerabilitiesTerminal(report, { surface });
      expect(text).toContain("1 advisory affects this version");
      expect(text.replace(/\s+/g, " ")).toContain(
        `1 advisory does not affect this version, 2 undecided (4 in total). Use ${surface === "mcp" ? 'advisory_scope="unknown"' : "--scope unknown"} to list the undecided.`,
      );
      expect(text.replace(/\s+/g, " ")).toContain(
        surface === "mcp" ? 'advisory_scope="unknown"' : "--scope unknown",
      );
      expect(text).not.toContain(
        surface === "mcp" ? "--scope unknown" : "advisory_scope=",
      );
    });
  }
  it("does not label an unknown advisory historical or claim a clean version", () => {
    const text = formatPackageVulnerabilitiesTerminal(unknownFixture(), {
      filter: { advisoryScope: "unknown" },
    });
    expect(text).toContain(
      "No advisories are confirmed to affect this version",
    );
    expect(text).not.toContain("No known advisories");
    expect(text).toContain("[unknown]");
    expect(text).not.toContain("[non-affecting]");
    expect(text).toContain("Advisory range could not be evaluated");
    // Long reasons wrap under the value column.
    expect(text).toContain(
      "    reason   Advisory range could not be evaluated; Advisory has no affected\n             ranges\n",
    );
    expect(text).not.toContain("FUTURE_REASON");
  });
  it("explains an unknown row with only an unfamiliar reason and no completeness field", () => {
    const report = unknownFixture();
    report.security!.vulnerabilities![0]!.assessmentReasons = ["FUTURE_REASON"];
    const text = formatPackageVulnerabilitiesTerminal(report, {
      filter: { advisoryScope: "unknown" },
    });
    expect(text).toContain("Some advisory results could not be determined.");
    expect(text).not.toContain("FUTURE_REASON");
  });
  it("renders future status values verbatim and wraps prose", () => {
    const report = unknownFixture();
    report.security!.assessmentStatus = "FUTURE_STATUS";
    report.security!.vulnerabilities![0]!.assessmentStatus =
      "FUTURE_ADVISORY_STATUS";
    const text = formatPackageVulnerabilitiesTerminal(report, {
      terminalWidth: 55,
    });
    expect(text).toContain("FUTURE_STATUS");
    expect(text).toContain("[FUTURE_ADVISORY_STATUS]");
    expect(text).not.toContain("[non-affecting]");
    expect(
      text.split("\n").find((line) => line.includes("does not affect"))!.length,
    ).toBeLessThanOrEqual(55);
  });
  it("keeps zero unknown in JSON but omits the unknown text line", () => {
    const report = zeroVulnsFixture();
    Object.assign(report.security!, {
      assessmentStatus: "NON_AFFECTING",
      unknownVulnerabilityCount: 0,
    });
    expect(
      buildPackageVulnerabilitiesSuccessPayload(report).summary
        .unknownVulnerabilityCount,
    ).toBe(0);
    const text = formatPackageVulnerabilitiesTerminal(report);
    expect(text).not.toContain("NON_AFFECTING");
    expect(text).not.toContain("unknown");
  });
});

describe("reviewed assessment presentation", () => {
  it("omits implied row statuses and empty reasons from JSON, preserving incomplete evidence", () => {
    const report = cloneFixture();
    report.security!.vulnerabilities = [
      {
        osvId: "A",
        affectsInspectedVersion: true,
        assessmentStatus: "AFFECTED",
        assessmentReasons: [],
      },
      {
        osvId: "B",
        affectsInspectedVersion: false,
        assessmentStatus: "NON_AFFECTING",
        assessmentReasons: [],
      },
      {
        osvId: "C",
        affectsInspectedVersion: true,
        assessmentStatus: "AFFECTED",
        assessmentReasons: ["INVALID_RANGE"],
      },
    ];
    const rows = buildPackageVulnerabilitiesSuccessPayload(report).advisories!;
    for (const id of ["A", "B"]) {
      expect(
        rows.find((row) => row.id === id)?.assessmentStatus,
      ).toBeUndefined();
      expect(
        rows.find((row) => row.id === id)?.assessmentReasons,
      ).toBeUndefined();
    }
    expect(rows.find((row) => row.id === "C")?.assessmentReasons).toEqual([
      "INVALID_RANGE",
    ]);
    expect(formatPackageVulnerabilitiesTerminal(report)).not.toContain(
      "reason ",
    );
  });
  it("keeps the severity counts in the opening and gives one reconciliation line", () => {
    const report = cloneFixture();
    Object.assign(report.security!, {
      unknownVulnerabilityCount: 3,
      assessmentStatus: "AFFECTED",
    });
    const text = formatPackageVulnerabilitiesTerminal(report, {
      terminalWidth: 200,
    });
    const lines = text.split("\n");
    expect(lines[1]).toContain("affect this version");
    expect(lines[2]).toBe("Upgrade to 4.18.2 fixes all 6 advisories.");
    expect(lines[3]).toContain("3 advisories undecided");
    expect(lines[3]).toContain("Use --scope unknown to list the undecided.");
    expect(text).not.toContain("Assessment AFFECTED");
  });
  it("shows a readable invalid-range marker only for unconfirmed advisories", () => {
    const report = zeroVulnsFixture();
    Object.assign(report.security!, {
      unknownVulnerabilityCount: 1,
      assessmentStatus: "UNKNOWN",
      allVulnerabilityCount: 1,
      vulnerabilities: [
        {
          osvId: "unknown",
          affectsInspectedVersion: false,
          assessmentStatus: "UNKNOWN",
          assessmentReasons: ["INVALID_RANGE"],
          affectedVersionRanges: ["osv-invalid:"],
        },
      ],
    });
    const text = formatPackageVulnerabilitiesTerminal(report, {
      filter: { advisoryScope: "unknown" },
    });
    expect(text).toContain("(unevaluable source range)");
    expect(text).not.toContain("osv-invalid:");
    expect(text).toContain("Advisory range could not be evaluated");
  });
  // A complete assessment without any advisory, as for matplotlib 3.8.0.
  it.each([
    [
      "unknown",
      "No known advisories affect this version, and none are undecided.",
    ],
    [
      "all",
      "No known advisories affect this version; the package has no known advisories.",
    ],
    [
      "non_affecting",
      "No known advisories affect this version; the package has no non-affecting advisories.",
    ],
    [
      "disputed",
      "No known advisories affect this version; no non-affecting advisory is disputed.",
    ],
  ] as const)("says what an empty %s scope means", (advisoryScope, line) => {
    const report = zeroVulnsFixture();
    Object.assign(report.security!, {
      assessmentStatus: "NON_AFFECTING",
      assessmentComplete: true,
      unknownVulnerabilityCount: 0,
      undecidedOutsideComponentsCount: 0,
    });
    const text = formatPackageVulnerabilitiesTerminal(report, {
      filter: { advisoryScope },
      terminalWidth: 200,
    });
    expect(text).toContain(`\n${line}\n`);
    expect(text).not.toContain("filter");
  });
  it.each([1, undefined])(
    "does not say that none are undecided with %p outside bundled components",
    (undecidedOutsideComponentsCount) => {
      const report = zeroVulnsFixture();
      Object.assign(report.security!, {
        assessmentStatus: "NON_AFFECTING",
        assessmentComplete: true,
        unknownVulnerabilityCount: 0,
        undecidedOutsideComponentsCount,
      });
      const text = formatPackageVulnerabilitiesTerminal(report, {
        filter: { advisoryScope: "unknown" },
        terminalWidth: 200,
      });
      expect(text).toContain(
        "\nNo advisories are confirmed to affect this version.\n",
      );
      expect(text).not.toContain("undecided.");
    },
  );
  // Completeness settles the package's findings, not the bundled advisories.
  it.each(["unknown", "all", "non_affecting", "disputed"] as const)(
    "makes no absolute claim in an empty %s scope with unresolved coverage",
    (advisoryScope) => {
      const text = (
        affected: boolean,
        unresolved: number,
        verbose: boolean,
      ) => {
        const report = affected ? cloneFixture() : zeroVulnsFixture();
        if (affected) report.security!.vulnerabilities = [];
        Object.assign(report.security!, {
          assessmentStatus: affected ? "AFFECTED" : "NON_AFFECTING",
          assessmentComplete: true,
          unknownVulnerabilityCount: 0,
          undecidedOutsideComponentsCount: 0,
          componentCoverage: [
            {
              component: "libfoo",
              componentVersion: "1.0",
              platform: "manylinux_2_28_x86_64",
              unresolvedAdvisoryCount: unresolved,
              continuingAdvisoryCount: 0,
              reasons: unresolved
                ? [
                    {
                      reasonCode: "range",
                      summary: "The range is open.",
                      nextStep: "Check the releases.",
                      progress: "STOPPED",
                      advisoryCount: 1,
                      advisoryIds: ["CVE-OPEN"],
                    },
                  ]
                : [],
            },
          ],
        });
        return formatPackageVulnerabilitiesTerminal(report, {
          filter: { advisoryScope },
          terminalWidth: 200,
          verbose,
        });
      };
      const absolute =
        /none are undecided|are undecided for this version|the package has no|is disputed/;
      for (const verbose of [false, true]) {
        const open = text(false, 1, verbose);
        expect(open).toContain(
          "\nNo advisories are confirmed to affect this version; GitHits could not determine whether 1 bundled advisory applies",
        );
        expect(open).not.toMatch(absolute);
        expect(text(true, 1, verbose)).not.toMatch(absolute);
        // The same reports with everything resolved do make it.
        expect(text(false, 0, verbose)).toMatch(absolute);
        if (advisoryScope === "unknown")
          expect(text(true, 0, verbose)).toMatch(absolute);
      }
    },
  );
  it("says under a severity filter only that no undecided advisory matches it", () => {
    // The filter also applies to the counts: one undecided bundled advisory
    // below the threshold is only in its component row.
    const report = (affected: boolean) => {
      const value = affected ? cloneFixture() : zeroVulnsFixture();
      Object.assign(value.security!, {
        assessmentStatus: affected ? "AFFECTED" : "NON_AFFECTING",
        assessmentComplete: false,
        unknownVulnerabilityCount: 0,
        undecidedOutsideComponentsCount: 0,
        componentCoverage: [
          {
            component: "libfoo",
            componentVersion: "1.0",
            platform: "manylinux_2_28_x86_64",
            unresolvedAdvisoryCount: 1,
            continuingAdvisoryCount: 0,
            reasons: [
              {
                reasonCode: "range",
                summary: "The range is open.",
                nextStep: "Check the releases.",
                progress: "STOPPED",
                advisoryCount: 1,
                advisoryIds: ["CVE-HIDDEN"],
              },
            ],
          },
        ],
      });
      return value;
    };
    const text = (affected: boolean, complete = false) => {
      const value = report(affected);
      if (complete)
        Object.assign(value.security!, {
          assessmentComplete: true,
          componentCoverage: [],
        });
      return formatPackageVulnerabilitiesTerminal(value, {
        filter: { advisoryScope: "unknown", minSeverity: "high" },
        terminalWidth: 200,
      });
    };
    for (const complete of [false, true]) {
      expect(text(true, complete)).toContain(
        "\nNo undecided advisories match the severity filter.\n",
      );
      expect(text(false, complete)).toContain(
        "No finding matches the severity filter",
      );
      for (const affected of [false, true])
        expect(text(affected, complete)).not.toMatch(
          /none are undecided|No advisories are undecided/,
        );
    }
    expect(text(true)).toContain("whether 1 bundled advisory applies");
  });
  it("says that none are undecided for an affected release only when that is known", () => {
    const text = (
      advisoryScope: "unknown" | "all",
      security: Partial<NonNullable<VulnerabilityReport["security"]>> = {},
    ) => {
      const report = cloneFixture();
      Object.assign(report.security!, {
        assessmentStatus: "AFFECTED",
        assessmentComplete: true,
        unknownVulnerabilityCount: 0,
        undecidedOutsideComponentsCount: 0,
        ...security,
      });
      return formatPackageVulnerabilitiesTerminal(report, {
        filter: { advisoryScope },
        terminalWidth: 200,
      });
    };
    const line = "\nNo advisories are undecided for this version.\n";
    expect(text("unknown")).toContain(line);
    expect(text("all")).not.toContain(line);
    for (const open of [
      { assessmentComplete: false },
      { unknownVulnerabilityCount: 1 },
      { undecidedOutsideComponentsCount: 1 },
      { undecidedOutsideComponentsCount: undefined },
    ])
      expect(text("unknown", open)).not.toContain(line);
  });
  it("separates unknown from historical transitive occurrences in ALL", () => {
    const report = transitiveVulnerabilityFixture();
    report.transitive!.advisoryScope = "ALL";
    Object.assign(report.transitive!, {
      affectedCount: 6,
      nonAffectingCount: 0,
      unknownCount: 1,
      totalCount: 7,
    });
    const row = report.transitive!.packages[0]!.occurrences[0]!;
    Object.assign(row, {
      assessmentStatus: "UNKNOWN",
      affectsResolvedVersion: false,
      matchedAffectedVersionRanges: [],
      fixVersionsAboveResolved: [],
      nearestFixedVersion: undefined,
    });
    const text = formatPackageVulnerabilitiesTerminal(report, {
      filter: { advisoryScope: "all" },
      terminalWidth: 250,
    });
    expect(text).toContain("6 affected, 0 non-affecting, 1 undecided");
    expect(text).toContain("zeta@2.0.0  [unknown]");
    expect(text).not.toContain("[non-affecting]");
    expect(
      buildPackageVulnerabilitiesSuccessPayload(report)
        .transitive?.packages.find((pkg) => pkg.name === "zeta")
        ?.occurrences.find((row) => row.assessmentStatus === "UNKNOWN"),
    ).toBeDefined();
  });
});

describe("status-only report wording", () => {
  it.each([
    [
      "UNSUPPORTED",
      "Vulnerability data unavailable for this package assessment; no findings is not evidence of safety.",
    ],
    ["UNKNOWN", "\nSome advisory results could not be determined.\n"],
    ["NOT_ASSESSED", "No concrete version assessed."],
    ["FUTURE_STATUS", "FUTURE_STATUS"],
  ])("explains %s without claiming a clean version", (status, message) => {
    const report = zeroVulnsFixture();
    Object.assign(report.security!, {
      assessmentStatus: status,
      unknownVulnerabilityCount: 0,
    });
    const text = formatPackageVulnerabilitiesTerminal(report, {
      terminalWidth: 200,
    });
    expect(text).toContain(message!);
    expect(text).not.toContain("No known advisories");
    expect(text).not.toContain("--scope unknown");
  });
});

describe("round 2 occurrence evidence", () => {
  it.each([
    ["AFFECTED", true, undefined],
    ["NON_AFFECTING", false, undefined],
    ["UNKNOWN", false, "UNKNOWN"],
    ["FUTURE_STATUS", false, "FUTURE_STATUS"],
    ["AFFECTED", false, "AFFECTED"],
  ] as const)(
    "preserves only non-implied occurrence status %s",
    (status, affected, expected) => {
      const report = transitiveVulnerabilityFixture();
      report.transitive!.advisoryScope = "ALL";
      for (const pkg of report.transitive!.packages)
        for (const occurrence of pkg.occurrences)
          Object.assign(occurrence, {
            assessmentStatus: status,
            affectsResolvedVersion: affected,
          });
      const payload = JSON.parse(
        JSON.stringify(buildPackageVulnerabilitiesSuccessPayload(report)),
      );
      for (const pkg of payload.transitive.packages)
        for (const occurrence of pkg.occurrences)
          expect(occurrence.assessmentStatus).toBe(expected);
    },
  );
  it("keeps the CLI scope flag and value together at 80 columns", () => {
    const report = cloneFixture();
    Object.assign(report.security!, {
      nonAffectingVulnerabilityCount: 8,
      unknownVulnerabilityCount: 3,
      allVulnerabilityCount: 31,
      assessmentStatus: "AFFECTED",
    });
    const text = formatPackageVulnerabilitiesTerminal(report, {
      terminalWidth: 80,
    });
    expect(
      text.split("\n").some((line) => line.includes("--scope unknown")),
    ).toBe(true);
    const start = text.indexOf("8 advisories do not affect");
    const lines = text.slice(start).split("\n").slice(0, 2);
    expect(lines.every((line) => line.length <= 80)).toBe(true);
    expect(lines.join(" ").replace(/\s+/g, " ")).toContain(
      "8 advisories do not affect this version, 3 undecided (31 in total). Use --scope unknown to list the undecided.",
    );
  });
});

describe("complete transitive unknown evidence", () => {
  function unknownReport(): VulnerabilityReport {
    const report = transitiveVulnerabilityFixture();
    const occurrence = structuredClone(
      report.transitive!.packages[0]!.occurrences[0]!,
    );
    Object.assign(occurrence, {
      assessmentStatus: "UNKNOWN",
      assessmentReasons: ["INVALID_RANGE", "FUTURE_REASON"],
      affectsResolvedVersion: false,
      matchedAffectedVersionRanges: [],
      fixVersionsAboveResolved: [],
      nearestFixedVersion: undefined,
    });
    report.transitive = {
      advisoryScope: "UNKNOWN",
      totalPackagesAnalyzed: 5,
      packageCount: 1,
      occurrenceCount: 1,
      affectedCount: 19,
      nonAffectingCount: 115,
      unknownCount: 1,
      totalCount: 135,
      packages: [
        {
          registry: "PYPI",
          name: "unknown-only",
          occurrenceCount: 1,
          affectedCount: 0,
          nonAffectingCount: 0,
          unknownCount: 1,
          totalCount: 1,
          occurrences: [occurrence],
        },
      ],
    };
    return report;
  }
  it("preserves unknown-only package counts and reasons in lean JSON and readable text", () => {
    const report = unknownReport();
    const payload = JSON.parse(
      JSON.stringify(buildPackageVulnerabilitiesSuccessPayload(report)),
    );
    expect(payload.transitive).toMatchObject({
      advisoryScope: "unknown",
      summary: {
        affectedCount: 19,
        nonAffectingCount: 115,
        unknownCount: 1,
        totalCount: 135,
        occurrenceCount: 1,
      },
      packages: [
        {
          occurrences: [
            {
              assessmentStatus: "UNKNOWN",
              assessmentReasons: ["INVALID_RANGE", "FUTURE_REASON"],
            },
          ],
        },
      ],
    });
    for (const surface of ["cli", "mcp"] as const) {
      const text = formatPackageVulnerabilitiesTerminal(report, {
        surface,
        terminalWidth: 80,
      });
      expect(text).toContain("1 undecided advisory occurrence");
      expect(text).not.toContain("unknown-only:");
      expect(text).toContain("Advisory range could not be evaluated");
      expect(text).not.toContain("FUTURE_REASON");
      expect(text).toContain("[unknown]");
      expect(text).not.toContain("[non-affecting]");
      expect(text).not.toContain("nearest fix");
    }
  });
  it("uses authoritative unknown totals and native hints under affected-only output", () => {
    const report = unknownReport();
    report.transitive!.advisoryScope = "AFFECTED";
    report.transitive!.packages = [];
    report.transitive!.packageCount = 0;
    report.transitive!.occurrenceCount = 0;
    for (const surface of ["cli", "mcp"] as const) {
      const text = formatPackageVulnerabilitiesTerminal(report, {
        surface,
        terminalWidth: 80,
      });
      expect(text).toContain(
        surface === "cli" ? "--scope unknown" : 'advisory_scope="unknown"',
      );
      expect(text.replace(/\s+/g, " ")).toContain(
        "115 advisory occurrences do not affect the resolved versions, 1 undecided (135 in total).",
      );
    }
  });

  it("retains nonempty reasons in JSON while omitting affected reason prose", () => {
    const report = transitiveVulnerabilityFixture();
    const row = report.transitive!.packages[0]!.occurrences[0]!;
    Object.assign(row, {
      assessmentStatus: "AFFECTED",
      assessmentReasons: ["INVALID_RANGE"],
    });
    const occurrence = buildPackageVulnerabilitiesSuccessPayload(report)
      .transitive!.packages.find(
        (pkg) => pkg.name === report.transitive!.packages[0]!.name,
      )!
      .occurrences.find((o) => o.id === row.advisory.osvId)!;
    expect(occurrence.assessmentReasons).toEqual(["INVALID_RANGE"]);
    expect(occurrence.assessmentStatus).toBeUndefined();
    expect(formatPackageVulnerabilitiesTerminal(report)).not.toContain(
      "Advisory range could not be evaluated",
    );
  });
  it("preserves empty ALL-scope wording when unknown is zero", () => {
    const report = transitiveVulnerabilityFixture();
    Object.assign(report.transitive!, {
      advisoryScope: "ALL",
      occurrenceCount: 0,
      packageCount: 0,
      affectedCount: 0,
      nonAffectingCount: 0,
      unknownCount: 0,
      totalCount: 0,
      packages: [],
    });
    expect(formatPackageVulnerabilitiesTerminal(report)).toContain(
      "No advisory occurrences found.",
    );
  });
  it("keeps zero-unknown text unchanged while retaining zero in JSON", () => {
    const report = transitiveVulnerabilityFixture();
    const before = formatPackageVulnerabilitiesTerminal(report);
    Object.assign(report.transitive!, {
      affectedCount: 7,
      nonAffectingCount: 0,
      unknownCount: 0,
      totalCount: 7,
    });
    for (const pkg of report.transitive!.packages)
      Object.assign(pkg, { unknownCount: 0 });
    expect(formatPackageVulnerabilitiesTerminal(report)).toBe(before);
    const payload = JSON.parse(
      JSON.stringify(buildPackageVulnerabilitiesSuccessPayload(report)),
    );
    expect(payload.transitive.summary.unknownCount).toBe(0);
    expect(
      payload.transitive.packages.every(
        (pkg: { unknownCount?: number }) => pkg.unknownCount === undefined,
      ),
    ).toBe(true);
  });
  it("preserves future statuses and raw reasons while sanitizing their prose", () => {
    const report = unknownReport();
    const row = report.transitive!.packages[0]!.occurrences[0]!;
    row.assessmentStatus = "FUTURE_STATUS";
    row.assessmentReasons = ["FUTURE_REASON\u001b[31m"];
    const text = formatPackageVulnerabilitiesTerminal(report);
    expect(text).toContain("[FUTURE_STATUS]");
    expect(text).not.toContain("\u001b");
    expect(
      buildPackageVulnerabilitiesSuccessPayload(report).transitive!.packages[0]!
        .occurrences[0]!.assessmentReasons,
    ).toEqual(row.assessmentReasons);
    row.assessmentReasons = [];
    expect(
      JSON.stringify(buildPackageVulnerabilitiesSuccessPayload(report)),
    ).not.toContain('"assessmentReasons":[]');
  });
});

describe("round 1 transitive count projection", () => {
  function countedReport(
    scope: "AFFECTED" | "NON_AFFECTING" | "UNKNOWN" | "ALL",
  ): VulnerabilityReport {
    const report = transitiveVulnerabilityFixture();
    const source = report.transitive!.packages[0]!.occurrences[0]!;
    const counts = {
      affectedCount: 2,
      nonAffectingCount: 3,
      unknownCount: 4,
      totalCount: 9,
    };
    const rows = Array.from({ length: 9 }, (_, i) => ({
      ...structuredClone(source),
      version: `1.${i}`,
      affectsResolvedVersion: i < 2,
      assessmentStatus:
        i < 2 ? "AFFECTED" : i < 5 ? "NON_AFFECTING" : "UNKNOWN",
      matchedAffectedVersionRanges: i < 2 ? ["<2.0"] : [],
      fixVersionsAboveResolved: [],
      nearestFixedVersion: undefined,
      advisory: { ...source.advisory, osvId: `ADVISORY-${i}` },
    })).filter((row) => scope === "ALL" || row.assessmentStatus === scope);
    report.transitive = {
      ...counts,
      advisoryScope: scope,
      totalPackagesAnalyzed: 9,
      packageCount: 1,
      occurrenceCount: rows.length,
      packages: [
        {
          ...counts,
          registry: "PYPI",
          name: "torch",
          occurrenceCount: rows.length,
          occurrences: rows,
        },
      ],
    };
    return report;
  }
  it.each([
    ["AFFECTED", { nonAffectingCount: 3, unknownCount: 4 }],
    ["NON_AFFECTING", { affectedCount: 2, unknownCount: 4 }],
    ["UNKNOWN", { affectedCount: 2, nonAffectingCount: 3 }],
    ["ALL", {}],
  ] as const)(
    "omits only implied new package counts in %s",
    (scope, expected) => {
      const payload = JSON.parse(
        JSON.stringify(
          buildPackageVulnerabilitiesSuccessPayload(countedReport(scope)),
        ),
      );
      expect(payload.transitive.summary).toMatchObject({
        affectedCount: 2,
        nonAffectingCount: 3,
        unknownCount: 4,
        totalCount: 9,
      });
      const pkg = payload.transitive.packages[0];
      expect(
        Object.fromEntries(
          Object.entries(pkg).filter(([key]) =>
            [
              "affectedCount",
              "nonAffectingCount",
              "unknownCount",
              "totalCount",
            ].includes(key),
          ),
        ),
      ).toEqual(expected);
      for (const row of pkg.occurrences) {
        expect(Object.hasOwn(row, "matchedAffectedVersionRanges")).toBe(true);
        expect(Object.hasOwn(row, "fixVersionsAboveResolved")).toBe(true);
        if (!row.affectsResolvedVersion) {
          expect(row.matchedAffectedVersionRanges).toEqual([]);
          expect(row.fixVersionsAboveResolved).toEqual([]);
        }
      }
    },
  );
  it.each(["AFFECTED", "NON_AFFECTING", "UNKNOWN", "ALL"] as const)(
    "uses shared hint wording and package-line policy for %s",
    (scope) => {
      for (const surface of ["cli", "mcp"] as const) {
        const text = formatPackageVulnerabilitiesTerminal(
          countedReport(scope),
          { surface, terminalWidth: 80 },
        );
        const transitive = text.split("Resolved dependencies")[1]!;
        if (scope === "AFFECTED" || scope === "NON_AFFECTING") {
          expect(transitive).toContain("\n  torch: ");
          expect(transitive).toContain(
            surface === "cli" ? "--scope unknown" : 'advisory_scope="unknown"',
          );
          expect(transitive.replace(/\s+/g, " ")).toContain(
            "3 advisory occurrences do not affect the resolved versions, 4 undecided (9 in total). Use",
          );
          expect(transitive.replace(/\s+/g, " ")).toContain(
            "torch: 2 affected, 3 not affecting, 4 undecided (9 in total)",
          );
        } else {
          expect(transitive).not.toContain("\n  torch: ");
          if (scope === "UNKNOWN")
            expect(transitive).toContain("The reasons are below.");
          else {
            expect(transitive).toContain(
              "2 affected, 3 non-affecting, 4 undecided",
            );
            expect(transitive).not.toContain("to list the undecided");
            expect(transitive).not.toContain("reasons are below");
          }
        }
        expect(transitive.split("\n").every((line) => line.length <= 80)).toBe(
          true,
        );
      }
    },
  );
  it("sorts namespaced count lines like JSON without changing backend order", () => {
    const report = countedReport("AFFECTED");
    const pkg = report.transitive!.packages[0]!;
    report.transitive!.packages.push(
      { ...structuredClone(pkg), registry: "NPM", name: "zebra" },
      { ...structuredClone(pkg), registry: "NPM", name: "alpha" },
    );
    report.transitive!.packageCount = 3;
    const original = structuredClone(report);
    const identities = buildPackageVulnerabilitiesSuccessPayload(
      report,
    ).transitive!.packages.map((row) => `${row.registry}:${row.name}`);
    expect(identities).toEqual(["npm:alpha", "npm:zebra", "pypi:torch"]);
    for (const surface of ["cli", "mcp"] as const) {
      const text = formatPackageVulnerabilitiesTerminal(report, { surface });
      const countLines = text
        .split("\n")
        .filter((line) =>
          identities.some((identity) => line.startsWith(`  ${identity}: `)),
        );
      expect(countLines.map((line) => line.split(": ")[0]!.trim())).toEqual(
        identities,
      );
    }
    expect(report).toEqual(original);
  });
});

it("normalizes zero-column widths for dependency source follow-ups", () => {
  const report = transitiveVulnerabilityFixture();
  report.sourceDetails = [];
  for (const surface of ["cli", "mcp"] as const) {
    expect(
      formatPackageVulnerabilitiesTerminal(report, {
        surface,
        terminalWidth: 0,
      }),
    ).toBe(
      formatPackageVulnerabilitiesTerminal(report, {
        surface,
        terminalWidth: 20,
      }),
    );
  }
});

describe("actionable report assessment notices", () => {
  it.each([
    ["SOURCE_PREPARING", "Some advisory assessments are still running"],
    [
      "SOURCE_NOT_ASSESSED",
      "Some advisory assessments are not available for this release",
    ],
    ["SOURCE_INCOMPLETE", "Some advisory results could not be determined"],
    ["SOURCE_UNAVAILABLE", "Some advisory data is unavailable"],
  ])("explains %s without the generic coverage dump", (reason, expected) => {
    const report = zeroVulnsFixture();
    Object.assign(report.security!, {
      assessmentComplete: false,
      assessmentReasons: [reason],
      assessmentStatus: "NON_AFFECTING",
      unknownVulnerabilityCount: 0,
    });
    const before = buildPackageVulnerabilitiesSuccessPayload(report);
    const text = formatPackageVulnerabilitiesTerminal(report);
    expect(text.replace(/\s+/g, " ")).toContain(expected);
    expect(text).not.toMatch(
      /Coverage:|coverage is incomplete|checks preparing|checks not assessed/,
    );
    expect(text).toContain(
      "No advisories are confirmed to affect this version.",
    );
    expect(buildPackageVulnerabilitiesSuccessPayload(report)).toEqual(before);
    expect(before.summary.assessmentReasons).toEqual([reason]);
  });
});

describe("global advisory reasons stay actionable", () => {
  it.each([
    ["LOOKUP_FAILED", "Advisory lookup failed"],
    ["INVALID_VERSION", "Version could not be evaluated"],
    [
      "FUTURE_REASON\u001b[31m",
      "Some advisory results could not be determined",
    ],
  ])(
    "keeps %s visible when there are no advisory rows",
    (reason, explanation) => {
      const report = zeroVulnsFixture();
      Object.assign(report.security!, {
        assessmentComplete: false,
        assessmentStatus: "UNKNOWN",
        assessmentReasons: [reason],
        unknownVulnerabilityCount: 0,
      });
      for (const surface of ["cli", "mcp"] as const) {
        const text = formatPackageVulnerabilitiesTerminal(report, { surface });
        expect(text.replace(/\s+/g, " ")).toContain(explanation);
        expect(text).not.toMatch(
          /Run the report again|Review the|Verify the|--scope all --verbose/,
        );
        expect(text).not.toContain("Coverage");
        expect(text).not.toContain(ESC);
      }
      expect(
        buildPackageVulnerabilitiesSuccessPayload(report).summary
          .assessmentReasons,
      ).toEqual([reason]);
    },
  );
  it("does not let a running-check notice hide an independent advisory lookup failure", () => {
    const report = zeroVulnsFixture();
    Object.assign(report.security!, {
      assessmentComplete: false,
      assessmentStatus: "UNKNOWN",
      assessmentReasons: ["SOURCE_PREPARING", "LOOKUP_FAILED"],
    });
    const text = formatPackageVulnerabilitiesTerminal(report).replace(
      /\s+/g,
      " ",
    );
    expect(text).toContain("Some advisory assessments are still running");
    expect(text).toContain("Advisory lookup failed");
    expect(text).not.toContain("Run the report again");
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
  "does not repeat the unsupported report fact while retaining distinct reasons %j",
  ({
    assessmentReasons: inputReasons,
  }: {
    assessmentReasons: readonly string[];
  }) => {
    const assessmentReasons = [...inputReasons];
    const report = zeroVulnsFixture();
    Object.assign(report.security!, {
      assessmentStatus: "UNSUPPORTED",
      assessmentComplete: false,
      assessmentReasons,
    });
    const before = buildPackageVulnerabilitiesSuccessPayload(report);
    const text = formatPackageVulnerabilitiesTerminal(report).replace(
      /\s+/g,
      " ",
    );
    expect(
      text.match(
        /(?:Vulnerability data unavailable for this package assessment|Advisory corpus coverage is incomplete for this registry)/g,
      ),
    ).toHaveLength(1);
    expect(text).not.toContain("Some advisory results could not be determined");
    expect(text.includes("Related findings are not established")).toBe(
      assessmentReasons.includes("RELATED_APPLICABILITY_UNPROVED"),
    );
    expect(text).not.toContain("FUTURE_REASON");
    expect(buildPackageVulnerabilitiesSuccessPayload(report)).toEqual(before);
  },
);

it("shows the backend analysis only where it changes the reading, in full when verbose", () => {
  const report = zeroVulnsFixture();
  const claim = {
    sourcePublisher: "OSV",
    origin: "PUBLISHED",
    kind: "AFFECTED_VERSIONS",
    implies: "AFFECTED",
    commitSha: null,
    commitUrl: null,
    fixCheck: null,
    containedInSource: null,
  };
  const ruledOut = {
    ...claim,
    id: "fix",
    sourceId: "CVE-ruled",
    sourceUrl: "https://example.test/cve-ruled.json",
    origin: "DERIVED",
    kind: "FIX_COMMIT",
    statement: "Names commit 55555555 as a fix.",
    commitSha: "5".repeat(40),
    commitUrl: "https://example.test/commit/5",
    implies: "NON_AFFECTING",
    fixCheck: "RULED_OUT",
    containedInSource: true,
  };
  const range = {
    ...claim,
    id: "range",
    sourceId: "GHSA-ruled",
    sourceUrl: "https://example.test/ghsa-ruled",
    statement: "Affects versions >=1.0.0 <1.0.1.",
    versionRange: ">=1.0.0 <1.0.1",
  };
  const backport = {
    ...ruledOut,
    id: "backport",
    sourceId: "CVE-backport",
    origin: "PUBLISHED",
    fixCheck: "CONSISTENT",
    statement: "Names commit 77777777 as a fix.",
    commitSha: "7".repeat(40),
    commitUrl: "https://example.test/commit/7",
  };
  const psf = {
    ...range,
    id: "psf",
    sourcePublisher: "PSF",
    sourceId: "PSF-1",
    sourceUrl: "https://example.test/psf-1",
    statement: "Affects versions <1.0.2.",
    versionRange: "<1.0.2",
  };
  const subject = {
    packageVersion: "1.0.0",
    sourceCommitSha: "6".repeat(40),
    sourceCommitUrl: "https://example.test/commit/6",
  };
  report.security = {
    ...report.security!,
    affectedVulnerabilityCount: 1,
    nonAffectingVulnerabilityCount: 1,
    vulnerabilities: [
      {
        osvId: "GHSA-ruled",
        assessmentStatus: "AFFECTED",
        affectsInspectedVersion: true,
        fixedInVersions: ["1.0.1"],
        analysis: {
          ...subject,
          conclusion: "AFFECTED",
          reasonCode: "LINKED_COMMIT_IS_NOT_THE_FIX",
          reason:
            "Package version 1.0.0 at source commit 66666666 is affected. Commit 55555555 was already in it.",
          claims: [range, ruledOut],
          conflicts: [
            {
              kind: "RANGE_AND_COMMIT_DISAGREE",
              claims: [range, ruledOut],
              decidedByClaimId: "range",
              reason: "The published range includes package version 1.0.0.",
            },
          ],
          openChecks: [],
        },
      },
      {
        osvId: "CVE-backport",
        assessmentStatus: "NON_AFFECTING",
        affectsInspectedVersion: false,
        analysis: {
          ...subject,
          conclusion: "NOT_AFFECTED",
          reasonCode: "FIX_COMMIT_CONTAINED",
          reason:
            "Package version 1.0.0 at source commit 66666666 is not affected. Fix commit 77777777 is in it.",
          claims: [psf, backport],
          conflicts: [
            {
              kind: "RANGE_AND_COMMIT_DISAGREE",
              claims: [psf, backport],
              decidedByClaimId: "backport",
              reason: "The fix commit is in the source commit.",
            },
          ],
          openChecks: [],
        },
      },
    ],
  };
  const flat = (text: string): string => text.replace(/\s+/g, " ");
  const block = (id: string, from: string): string =>
    flat(from.slice(from.indexOf(`${id}`)).split("\n\n")[0] ?? "");
  const compact = formatPackageVulnerabilitiesTerminal(report);
  // A ruled-out link beside an affected verdict adds nothing to act on.
  expect(block("GHSA-ruled", compact)).not.toMatch(
    /analysis|conflict|55555555/,
  );
  expect(block("CVE-backport", compact)).toContain(
    "analysis Package version 1.0.0 at source commit 66666666 is not affected. Fix commit 77777777 is in it. conflict PSF-1 (PSF) says affected; CVE-backport (OSV) says not affected [decided]. The fix commit is in the source commit.",
  );
  expect(compact).not.toContain("https://example.test/commit/");
  const verbose = formatPackageVulnerabilitiesTerminal(report, {
    verbose: true,
  });
  expect(block("GHSA-ruled", verbose)).toContain(
    "- CVE-ruled (OSV, derived) says not affected: Names commit 55555555 as a fix. Ruled out as the fix, in source commit 66666666. https://example.test/commit/5 https://example.test/cve-ruled.json",
  );
  expect(block("GHSA-ruled", verbose)).toContain(
    "- GHSA-ruled (OSV, published) says affected: Affects versions >=1.0.0 <1.0.1. [decided]",
  );
  const payload = JSON.parse(
    JSON.stringify(buildPackageVulnerabilitiesSuccessPayload(report)),
  );
  const ruled = payload.advisories.find(
    (row: { id: string }) => row.id === "GHSA-ruled",
  );
  // Full JSON carries the analysis exactly as the backend returned it.
  const sent = report.security!.vulnerabilities!.find(
    ({ osvId }) => osvId === "GHSA-ruled",
  )!.analysis;
  expect(ruled.analysis).toEqual(JSON.parse(JSON.stringify(sent)));
  expect(ruled.analysis.openChecks).toEqual([]);
  expect(ruled.analysis.claims[0].commitSha).toBeNull();
  // Compact JSON keeps every value and drops only nulls and empty lists.
  const compactRuled = JSON.parse(
    JSON.stringify(
      buildPackageVulnerabilitiesSuccessPayload(report, { compactJson: true }),
    ),
  ).advisories.find((row: { id: string }) => row.id === "GHSA-ruled");
  expect(compactRuled.analysis.claims[1]).toEqual({
    id: "fix",
    sourcePublisher: "OSV",
    sourceId: "CVE-ruled",
    sourceUrl: "https://example.test/cve-ruled.json",
    origin: "DERIVED",
    kind: "FIX_COMMIT",
    statement: "Names commit 55555555 as a fix.",
    commitSha: "5".repeat(40),
    commitUrl: "https://example.test/commit/5",
    implies: "NON_AFFECTING",
    fixCheck: "RULED_OUT",
    containedInSource: true,
  });
  expect(compactRuled.analysis).not.toHaveProperty("openChecks");
  expect(compactRuled.analysis.conflicts[0].decidedByClaimId).toBe("range");
});

it("notes an unavailable analysis only on its finding and only in verbose text", () => {
  const report = zeroVulnsFixture();
  const analysisError = {
    message: "Vulnerability analysis is temporarily unavailable.",
    code: "UPSTREAM_ERROR" as const,
    retryable: true as const,
  };
  report.security = {
    ...report.security!,
    affectedVulnerabilityCount: 2,
    vulnerabilities: [
      {
        osvId: "GHSA-failed",
        assessmentStatus: "AFFECTED",
        affectsInspectedVersion: true,
        fixedInVersions: ["1.0.1"],
        analysisError,
      },
      {
        osvId: "GHSA-intact",
        assessmentStatus: "AFFECTED",
        affectsInspectedVersion: true,
        fixedInVersions: ["1.0.1"],
      },
    ],
  };
  const note = "Unavailable for this finding; read the report again later.";
  const compact = formatPackageVulnerabilitiesTerminal(report);
  expect(compact).not.toContain("Unavailable");
  expect(compact).toContain("GHSA-failed");
  const verbose = formatPackageVulnerabilitiesTerminal(report, {
    verbose: true,
  });
  expect(verbose.split(note)).toHaveLength(2);
  const block = (id: string): string =>
    verbose.slice(verbose.indexOf(id)).split("\n\n")[0] ?? "";
  expect(block("GHSA-failed")).toContain(`    analysis     ${note}`);
  expect(block("GHSA-intact")).not.toContain("analysis");
  const payload = JSON.parse(
    JSON.stringify(
      buildPackageVulnerabilitiesSuccessPayload(report, { compactJson: true }),
    ),
  );
  const rows = new Map(
    payload.advisories.map((row: { id: string }) => [row.id, row]),
  );
  expect(rows.get("GHSA-failed")).toMatchObject({ analysisError });
  expect(rows.get("GHSA-intact")).not.toHaveProperty("analysisError");
});

it("points every view to disputed exclusions with the call that lists them", () => {
  const report = zeroVulnsFixture();
  report.security = {
    ...report.security!,
    affectedVulnerabilityCount: 1,
    nonAffectingVulnerabilityCount: 3,
    nonAffectingDisagreementCount: 2,
    vulnerabilities: [
      {
        osvId: "GHSA-affected",
        assessmentStatus: "AFFECTED",
        affectsInspectedVersion: true,
        fixedInVersions: ["1.0.1"],
      },
    ],
  };
  const line =
    "2 non-affecting advisories are disputed: a package source says they affect package version 1.0.0. List them with";
  for (const verbose of [false, true]) {
    const cli = formatPackageVulnerabilitiesTerminal(report, {
      verbose,
      terminalWidth: 200,
    });
    expect(cli.split(line)).toHaveLength(2);
    expect(cli).toContain(`${line} --scope disputed.`);
    const mcp = formatPackageVulnerabilitiesTerminal(report, {
      verbose,
      surface: "mcp",
      terminalWidth: 200,
    });
    expect(mcp).toContain(`${line} advisory_scope="disputed".`);
  }
  const one = structuredClone(report);
  one.security!.nonAffectingDisagreementCount = 1;
  expect(
    formatPackageVulnerabilitiesTerminal(one, { terminalWidth: 200 }),
  ).toContain(
    "1 non-affecting advisory is disputed: a package source says it affects package version 1.0.0. List it with --scope disputed.",
  );
  // No disputed exclusions, no line; JSON keeps the count either way.
  const none = structuredClone(report);
  none.security!.nonAffectingDisagreementCount = 0;
  expect(formatPackageVulnerabilitiesTerminal(none)).not.toContain("disputed");
  for (const [fixture, count] of [
    [report, 2],
    [none, 0],
  ] as const)
    expect(
      buildPackageVulnerabilitiesSuccessPayload(fixture, { compactJson: true })
        .summary.nonAffectingDisagreementCount,
    ).toBe(count);
});

it("labels the disputed listing as a subset of non-affecting advisories", () => {
  const report = zeroVulnsFixture();
  report.security = {
    ...report.security!,
    nonAffectingVulnerabilityCount: 3,
    vulnerabilities: [
      {
        osvId: "GHSA-disputed",
        assessmentStatus: "NON_AFFECTING",
        affectsInspectedVersion: false,
        fixedInVersions: ["0.9.0"],
      },
    ],
  };
  const text = formatPackageVulnerabilitiesTerminal(report, {
    filter: { advisoryScope: "disputed" },
  });
  expect(text).toContain(
    "Scope   non-affecting advisories a package source disputes",
  );
  expect(text).toContain("non-affecting advisories are listed");
  expect(text).toContain("GHSA-disputed  [non-affecting]");
  // Beside an affected finding, the count line names the subset.
  report.security!.affectedVulnerabilityCount = 1;
  report.security!.vulnerabilities!.push({
    osvId: "GHSA-affected",
    assessmentStatus: "AFFECTED",
    affectsInspectedVersion: true,
  });
  expect(
    formatPackageVulnerabilitiesTerminal(report, {
      filter: { advisoryScope: "disputed" },
    }),
  ).toContain("showing 2 disputed non-affecting advisories");
  expect(text).not.toContain("--scope disputed");
});

it("distinguishes a bound from an explicit fix and keeps independent findings", () => {
  const report = zeroVulnsFixture();
  report.package = { registry: "NPM", name: "axios", version: "1.21.0" };
  report.security = {
    affectedVulnerabilityCount: 2,
    allVulnerabilityCount: 2,
    nonAffectingVulnerabilityCount: 0,
    currentVersionAffected: true,
    vulnerabilities: [
      {
        osvId: "CVE-2026-144616",
        affectsInspectedVersion: true,
        matchedAffectedVersionRanges: [">=1.0.0 <1.22.0"],
      },
      {
        osvId: "GHSA-5gxj-9r28-x6r4",
        affectsInspectedVersion: true,
        affectedVersionRanges: [">=1.16.0"],
      },
    ],
  };
  const payload = buildPackageVulnerabilitiesSuccessPayload(report);
  expect(payload.advisories?.map((a) => a.fixEvidence)).toEqual([
    "not_reported",
    "not_reported",
  ]);
  expect(payload.upgradePaths).toBeUndefined();
  const text = formatPackageVulnerabilitiesTerminal(report);
  expect(text).toContain("<1.22.0");
  expect(text).toContain(">=1.16.0");
  expect(text.match(/none reported/g)).toHaveLength(2);
  expect(text.match(/none reported \(upper bound only\)/g)).toHaveLength(1);
  const first = report.security.vulnerabilities![0]!;
  first.matchedAffectedVersionRanges = [">=1.0.0 <=1.22.0"];
  expect(formatPackageVulnerabilitiesTerminal(report)).not.toContain(
    "upper bound only",
  );
  first.matchedAffectedVersionRanges = [">=1.0.0 <1.22.0"];
  expect(text).not.toContain("Range bounds do not verify a fix or target");
  expect(text).not.toContain("fixed in");
  report.security.vulnerabilities![0]!.fixedInVersions = ["1.22.0"];
  report.security.upgradePaths = ["1.23.0"];
  expect(buildPackageVulnerabilitiesSuccessPayload(report)).toMatchObject({
    upgradePathsStatus: "candidates_only",
    advisories: expect.arrayContaining([
      expect.objectContaining({
        fixEvidence: "source_reported",
        fixedIn: ["1.22.0"],
      }),
    ]),
  });
  const withFix = formatPackageVulnerabilitiesTerminal(report);
  expect(withFix).toContain("1.22.0 (source-reported)");
  expect(withFix).not.toContain("Upgrade targets unverified");
});

it("does not turn a missing security object into a negative assessment", () => {
  expect(
    formatPackageVulnerabilitiesTerminal({
      package: zeroVulnsFixture().package,
    }),
  ).toContain("could not check this version for advisories");
});

it("cites the primary project publication once and keeps extensive proof in verbose output", () => {
  const report = zeroVulnsFixture();
  const id = "GHSA-example",
    url = "https://github.com/example/example/security/advisories/GHSA-example";
  const publication = {
    advisoryId: id,
    originalId: id,
    url,
    sourcePublisher: "GITHUB_PROJECT",
  };
  const row = {
    osvId: id,
    affectsInspectedVersion: true,
    aliases: ["CVE-example"],
    duplicateIds: ["CVE-example"],
    affectedVersionRanges: ["<0.5", ">=1 <2"],
    affectedVersionRangesCount: 2,
    matchedAffectedVersionRanges: [">=1 <2"],
    fixedInVersions: ["2"],
    advisoryPublications: [
      {
        ...publication,
        sourcePublisher: "OSV",
        url: "https://example.org/osv",
      },
      publication,
    ],
  };
  report.security = {
    affectedVulnerabilityCount: 1,
    allVulnerabilityCount: 1,
    nonAffectingVulnerabilityCount: 0,
    vulnerabilities: [row],
    ...verifiedPaths("2"),
  };
  const json = buildPackageVulnerabilitiesSuccessPayload(report, {
    compactJson: true,
  });
  expect(json.advisories).toEqual([
    {
      id,
      advisoryUrl: url,
      sourcePublisher: "GITHUB_PROJECT",
      aliases: ["CVE-example"],
      affectsInspectedVersion: true,
      matchedAffectedVersionRanges: [">=1 <2"],
      fixedIn: ["2"],
      fixEvidence: "source_reported",
    },
  ]);
  const verbose = buildPackageVulnerabilitiesSuccessPayload(report);
  expect(verbose.advisories?.[0]?.affectedRanges).toEqual(
    row.affectedVersionRanges,
  );
  expect(verbose.advisories?.[0]?.advisoryPublications).toHaveLength(2);
  for (const surface of ["cli", "mcp"] as const) {
    const text = formatPackageVulnerabilitiesTerminal(report, {
      surface,
      requestedVersion: "1.0.0",
      terminalWidth: 60,
    });
    expect(text).toContain(url);
    expect(text).toContain("CVE-example");
    expect(text.split("\n")).toContain(
      surface === "cli"
        ? "githits pkg upgrade-review 'npm:clean@1.0.0' --to '2'"
        : 'pkg_upgrade_review registry="npm" package_name="clean" current_version="1.0.0" target_version="2"',
    );
    expect(text.split("Upgrade to 2 fixes it.")).toHaveLength(2);
    expect(text).not.toContain("<0.5");
  }
});

it("prefers an exact source fix within the exclusion sample and never infers it from ordering", () => {
  const report = zeroVulnsFixture();
  const sample = ["0.8", "1.0.0", "2"].map((version, i) => ({
    id: `GHSA-${i}`,
    fixedIn: [version, "3"],
  }));
  Object.assign(report.security!, {
    nonAffectingExamples: sample,
    nonAffectingVulnerabilityCount: 3,
    allVulnerabilityCount: 3,
  });
  const compact = () =>
    buildPackageVulnerabilitiesSuccessPayload(report, { compactJson: true })
      .summary.nonAffectingExamples;
  expect(compact()).toEqual([
    {
      id: "GHSA-1",
      matchingFix: "1.0.0",
      advisoryUrl: "https://github.com/advisories/GHSA-1",
    },
  ]);
  expect(formatPackageVulnerabilitiesTerminal(report)).toContain(
    "Source-reported fix: 1.0.0",
  );
  const verbose = formatPackageVulnerabilitiesTerminal(report, {
    verbose: true,
  });
  expect(verbose).toContain("GHSA-1 | Source-reported fixes: 1.0.0, 3");
  expect(
    buildPackageVulnerabilitiesSuccessPayload(report).summary
      .nonAffectingExamples,
  ).toEqual(sample);
  report.package.version = "1.1";
  expect(compact()?.[0]?.matchingFix).toBeUndefined();
  expect(formatPackageVulnerabilitiesTerminal(report)).not.toContain(
    "Source-reported fix:",
  );
});

it("keeps a grouped fix separate from the chosen alias publication", () => {
  const report = zeroVulnsFixture();
  const id = "GHSA-group";
  Object.assign(report.security!, {
    nonAffectingVulnerabilityCount: 1,
    allVulnerabilityCount: 1,
    nonAffectingExamples: [
      {
        id,
        fixedIn: ["1.0.0"],
        advisoryPublications: [
          {
            advisoryId: id,
            originalId: "CVE-other",
            sourcePublisher: "CVE_LIST",
            url: "https://example.org/cve",
          },
        ],
      },
    ],
  });
  const text = formatPackageVulnerabilitiesTerminal(report);
  expect(text).toContain(
    "Non-affecting example: GHSA-group (CVE List CVE-other)\nSource-reported fix: 1.0.0\nhttps://example.org/cve",
  );
});

function bundledGap(
  advisoryId: string,
  detail = "invalid events",
): VulnerabilityCoverageGap {
  return {
    advisoryId,
    check: "shipped_components",
    reason: "bundled_git_scope_unresolved",
    message: `${advisoryId} — GitHits could not tell whether the bundled code is affected (${detail}).`,
    nextStep:
      "Check the publisher's affected releases or request the report after source assessment can retry.",
  };
}

it("groups current bundled Git explanations only for matching advisory IDs", () => {
  const report = zeroVulnsFixture();
  const cause = "The advisory does not give a usable range of commits.";
  const current = (id: string): VulnerabilityCoverageGap => ({
    ...bundledGap(id),
    message: `${id} — GitHits could not tell whether the bundled code is affected. ${cause}`,
  });
  const gaps = [
    current("A"),
    current("B"),
    { ...current("D"), advisoryId: "C" },
  ];
  report.security!.coverageGaps = gaps;
  const render = (surface: "cli" | "mcp") =>
    formatPackageVulnerabilitiesTerminal(report, { surface }).replace(
      /\s+/g,
      " ",
    );
  const text = render("mcp");
  expect(text).toContain(
    `GitHits could not tell whether the bundled code is affected. ${cause} ${bundledGap("A").nextStep} IDs: A, B`,
  );
  expect(text).toContain(`C: ${current("D").message}`);
  const cli = render("cli");
  expect(cli).toContain(
    `GitHits could not tell whether the bundled code is affected. ${cause} ${bundledGap("A").nextStep} IDs: A, B`,
  );
  expect(cli).toContain(
    `${current("D").message} ${bundledGap("A").nextStep} Details: githits vulns C`,
  );
  expect(
    buildPackageVulnerabilitiesSuccessPayload(report).summary.coverageGaps,
  ).toEqual(gaps);
});

it("groups identical bundled checks regardless of their arrival order", () => {
  const report = zeroVulnsFixture();
  report.security!.coverageGaps = [
    bundledGap("A"),
    bundledGap("A", "invalid range"),
    bundledGap("B", "invalid range"),
    bundledGap("B"),
  ];
  const text = formatPackageVulnerabilitiesTerminal(report, {
    surface: "mcp",
  }).replace(/\s+/g, " ");
  expect(text).toContain("2 undecided advisories");
  expect(text).toContain(" IDs: A, B ");
  expect(formatPackageVulnerabilitiesTerminal(report)).toContain(
    "\n  IDs: A, B\n",
  );
  expect(text.match(/invalid events/g)).toHaveLength(1);
  expect(text.match(/invalid range/g)).toHaveLength(1);
});

it("groups bundled retries by the first UTC minute at or after each retry", () => {
  const report = zeroVulnsFixture();
  const gaps = [
    { ...bundledGap("A"), retryAt: "2026-12-11T01:59:37.482913+02:00" },
    { ...bundledGap("B"), retryAt: "2026-12-10T23:59:00.000001Z" },
    { ...bundledGap("C"), retryAt: "2026-12-11T00:00:00.000000Z" },
  ];
  report.security!.coverageGaps = gaps;
  const text = formatPackageVulnerabilitiesTerminal(report, {
    surface: "mcp",
  }).replace(/\s+/g, " ");
  expect(text).toContain(" IDs: A, B, C ");
  expect(text).toContain("retry after 2026-12-11 00:00 UTC");
  expect(formatPackageVulnerabilitiesTerminal(report)).toContain(
    "2026-12-11 00:00 UTC).\n  IDs: A, B, C\n",
  );
  const verbose = formatPackageVulnerabilitiesTerminal(report, {
    verbose: true,
  });
  for (const gap of gaps) expect(verbose).toContain(gap.retryAt);
  expect(
    buildPackageVulnerabilitiesSuccessPayload(report).summary.coverageGaps,
  ).toEqual(gaps);
});

it("groups only matching bundled source checks and preserves complete evidence", () => {
  const report = zeroVulnsFixture();
  const gaps = [
    bundledGap("A"),
    bundledGap("B"),
    bundledGap("B1"),
    bundledGap("B2"),
    bundledGap("C", "invalid range, invalid events"),
    { ...bundledGap("D"), nextStep: "Inspect the build." },
    { ...bundledGap("E"), retryAt: "2026-12-10T10:15:00Z" },
    { ...bundledGap("F"), retryAt: "2026-12-10T10:15:30Z" },
    // The same words group whatever the reason code.
    { ...bundledGap("G"), reason: "future_reason" },
    { ...bundledGap("H"), message: "Other evidence for H." },
    { ...bundledGap("I"), message: bundledGap("other").message },
  ];
  report.security!.assessmentComplete = true;
  report.security!.coverageGaps = gaps;
  for (const surface of ["cli", "mcp"] as const) {
    const options = { surface, terminalWidth: 56 };
    const text = formatPackageVulnerabilitiesTerminal(report, options).replace(
      /\s+/g,
      " ",
    );
    // Several advisories are one list. One is a CLI lookup, or an MCP label
    // unless the guidance names it.
    const group = (
      label: string,
      guidance: string,
      lookup: string,
      named = false,
    ) =>
      label.includes(", ")
        ? `${guidance} IDs: ${label}`
        : surface === "cli"
          ? `${guidance} Details${lookup}`
          : named
            ? guidance
            : `${label}: ${guidance}`;
    expect(text).toContain("11 undecided advisories");
    expect(text).toContain(
      group(
        "A, B, B1, B2, G",
        `GitHits could not tell whether the bundled code is affected (invalid events). ${bundledGap("A").nextStep}`,
        "",
      ),
    );
    expect(text).not.toContain("not shown");
    expect(text).toContain(
      group(
        "C",
        `GitHits could not tell whether the bundled code is affected (invalid range, invalid events). ${bundledGap("A").nextStep}`,
        ": githits vulns C",
      ),
    );
    expect(text).toContain(
      group(
        "D",
        "GitHits could not tell whether the bundled code is affected (invalid events). Inspect the build.",
        ": githits vulns D",
      ),
    );
    expect(text).toContain("retry after 2026-12-10 10:15 UTC");
    expect(text).toContain("retry after 2026-12-10 10:16 UTC");
    expect(text).toContain(
      group(
        "H",
        `Other evidence for H. ${bundledGap("A").nextStep}`,
        ": githits vulns H",
        true,
      ),
    );
    // H names its own ID, so neither surface adds a label.
    expect(text).not.toContain("H: ");
    expect(text).toContain(
      group(
        "I",
        `${bundledGap("other").message} ${bundledGap("A").nextStep}`,
        ": githits vulns I",
      ),
    );
    const verbose = formatPackageVulnerabilitiesTerminal(report, {
      ...options,
      verbose: true,
    }).replace(/\s+/g, " ");
    for (const item of gaps)
      expect(verbose).toContain(
        item.message.replace(`${item.advisoryId} — `, ""),
      );
  }
  expect(
    buildPackageVulnerabilitiesSuccessPayload(report).summary.coverageGaps,
  ).toEqual(gaps);
});

it("distinguishes scheduled retries at the same UTC time on different dates", () => {
  const report = zeroVulnsFixture();
  report.security!.coverageGaps = [
    "2026-12-10T00:15:00+02:00",
    "2026-12-11T00:15:00+02:00",
  ].map((retryAt) => ({
    check: "cve_list_package_claims",
    reason: "projection_incomplete",
    message: "GitHits is still importing CVE List package claims.",
    nextStep: "Retry when the import finishes.",
    retryAt,
  }));
  const text = formatPackageVulnerabilitiesTerminal(report, {
    terminalWidth: 200,
  });
  expect(text).toContain("retry after 2026-12-09 22:15 UTC");
  expect(text).toContain("retry after 2026-12-10 22:15 UTC");
});

describe("release corpus evidence", () => {
  const clock = "2026-12-01T04:05:06Z";
  const osv = {
    corpus: "OSV_PACKAGES",
    state: "READ",
    acquisitionStatus: "SUCCEEDED",
    lastSuccessAt: clock,
    lastFullSuccessAt: "2026-11-18T02:05:00Z",
  };
  it.each(["NPM", "PYPI", "MAVEN", "RUBYGEMS"])(
    "separates local reads and refresh history on a zero-match %s release",
    (registry) => {
      const report = zeroVulnsFixture();
      report.package.registry = registry;
      const corpusChecks = [
        osv,
        {
          ...osv,
          corpus: "CVE_LIST_PACKAGES",
          state: "EMPTY",
          acquisitionStatus: "FAILED",
          lastFullSuccessAt: null,
        },
        {
          ...osv,
          corpus: "OSV_REPOSITORY",
          lastSuccessAt: null,
          lastFullSuccessAt: null,
          acquisitionStatus: null,
        },
        {
          ...osv,
          corpus: "GITHUB_PROJECT_PACKAGES",
          state: "EMPTY",
          lastSuccessAt: null,
          lastFullSuccessAt: null,
          acquisitionStatus: "NOT_TRACKED",
        },
      ];
      Object.assign(report.security ?? {}, {
        assessmentStatus: "NON_AFFECTING",
        assessmentComplete: true,
        corpusChecks,
      });
      const summary = buildPackageVulnerabilitiesSuccessPayload(report, {
        compactJson: true,
      }).summary;
      expect(summary.corpusChecks).toEqual({
        OSV_PACKAGES: { state: "READ", refresh: "SUCCEEDED" },
        CVE_LIST_PACKAGES: { state: "EMPTY", refresh: "FAILED" },
        OSV_REPOSITORY: { state: "READ" },
        GITHUB_PROJECT_PACKAGES: { state: "EMPTY", refresh: "NOT_TRACKED" },
      });
      expect(
        buildPackageVulnerabilitiesSuccessPayload(report).summary.corpusChecks,
      ).toEqual(corpusChecks);
      expect(summary.sourceCoverage).toBeUndefined();
      expect(summary.feedFreshness).toBeUndefined();
      for (const surface of ["cli", "mcp"] as const) {
        const text = formatPackageVulnerabilitiesTerminal(report, { surface });
        expect(text.split("\n")[1]).toContain("No known advisories");
        expect(text.replace(/\s+/g, " ")).toContain(
          "Advisory sources: records found in OSV and OSV repository data; no records in CVE List (last update failed) or GitHub project advisories (project not tracked).",
        );
        expect(text).not.toContain("2026-");
        const verbose = formatPackageVulnerabilitiesTerminal(report, {
          surface,
          verbose: true,
        });
        expect(verbose).toContain(
          "OSV: records found; last updated 2026-12-01 04:05Z, last full import 2026-11-18\n  02:05Z",
        );
        expect(verbose).toContain(
          "CVE List: no records (last update failed); last updated 2026-12-01 04:05Z",
        );
        expect(verbose).toContain("OSV repository data: records found\n");
        expect(verbose).toContain(
          "GitHub project advisories: no records (project not tracked)",
        );
        expect(text).not.toMatch(
          /feed freshness unavailable|safe to|Non-affecting example/,
        );
      }
    },
  );
  it.each([
    [
      "PARTIAL",
      "PARTIAL",
      "Advisory sources: only partly read: OSV (last update incomplete).",
    ],
    [
      "NOT_CHECKED",
      "NOT_STARTED",
      "Advisory sources: not checked: OSV (not fetched yet).",
    ],
    [
      "UNAVAILABLE",
      "UNAVAILABLE",
      "Advisory sources: unavailable: OSV (update status unknown).",
    ],
    [
      "EMPTY",
      "RUNNING",
      "Advisory sources: no records in OSV (update in progress).",
    ],
  ])(
    "retains %s limitations and actionable unknowns",
    (state, acquisitionStatus, label) => {
      const report = zeroVulnsFixture();
      Object.assign(report.security ?? {}, {
        assessmentStatus: "UNKNOWN",
        assessmentComplete: false,
        unknownVulnerabilityCount: 1,
        allVulnerabilityCount: 1,
        corpusChecks: [
          {
            ...osv,
            state,
            acquisitionStatus,
            lastSuccessAt: null,
            lastFullSuccessAt: null,
          },
        ],
      });
      const text = formatPackageVulnerabilitiesTerminal(report, {
        surface: "mcp",
      });
      expect(text).toContain(label);
      expect(text).toContain('advisory_scope="unknown"');
      expect(text).not.toContain("No known direct");
    },
  );
});

it("keeps a confirmed port finding and one actionable limitation per missing check", () => {
  const report = cloneFixture();
  const security = report.security;
  if (!security) throw new Error("Missing test assessment");
  report.package.registry = "VCPKG";
  const gap = {
    check: "package_advisories",
    reason: "publisher_coverage_limited",
    message:
      "Microsoft's vcpkg advisory feed covers selected known port findings.",
    nextStep: "Consult the port maintainer.",
  };
  const recipe = {
    check: "release_source",
    reason: "missing_recipe_source",
    message: "The exact port recipe has no verified upstream source commit.",
    nextStep: "Check the recipe's source declaration.",
  };
  Object.assign(security, {
    assessmentStatus: "AFFECTED",
    assessmentComplete: false,
    corpusChecks: [
      {
        corpus: "VCPKG",
        state: "PARTIAL",
        acquisitionStatus: null,
        lastSuccessAt: null,
        lastFullSuccessAt: null,
      },
    ],
    coverageGaps: [gap, gap, recipe],
  });
  const text = formatPackageVulnerabilitiesTerminal(report, {
    terminalWidth: 200,
  });
  expect(text.split("\n")[1]).toContain("affect");
  expect(text).toContain("Advisory sources: only partly read: vcpkg ports.");
  // Each limitation states its own reason once.
  expect(text.match(/covers selected known port findings/g)).toHaveLength(1);
  expect(text).toContain(`${recipe.message} ${recipe.nextStep}`);
});

describe("selected release security support", () => {
  const claim = {
    source: "https://example.org/schedule",
    observedAt: "2026-04-08T04:05:06Z",
    endsOn: "2026-04-07",
    authority: "AGGREGATOR",
    method: "INTEGRATION",
  };
  const support = {
    product: "Example",
    line: "1",
    version: "1.0.0",
    scope: "Upstream security fixes",
    status: "END_OF_LIFE",
    endsOn: claim.endsOn,
    stale: false,
    securityEvidence: [claim],
    gaps: [],
  };
  const lifecycle = {
    findings: [],
    retainedWarnings: [],
    contentSafety: { filtered: false },
    upstreamSupport: support,
  };
  it.each([40, 60, 80])(
    "warns once at %i columns with no filtered findings",
    (terminalWidth) => {
      const report = { ...zeroVulnsFixture(), lifecycle };
      const filter = { minSeverity: "critical" as const };
      const text = formatPackageVulnerabilitiesTerminal(report, {
        terminalWidth,
        filter,
        useColors: false,
      });
      expect(text.match(/WARNING:/g)).toHaveLength(1);
      expect(text.replace(/\s+/g, " ")).toContain(
        "Example 1 security support ended 2026-04-07. Upstream security fixes may no longer arrive.",
      );
      expect(text).toContain("Source: example.org");
      expect(text).toContain("Filter");
      expect(
        text
          .split("WARNING:")[1]!
          .split("Source: example.org")[0]!
          .split("\n")
          .every((row) => row.length <= terminalWidth),
      ).toBe(true);
      expect(
        buildPackageVulnerabilitiesSuccessPayload(report, {
          compactJson: true,
          filter,
        }),
      ).toMatchObject({
        summary: { total: 0 },
        lifecycle: { upstreamSupport: support },
      });
    },
  );
  it("keeps an incomplete assessment and native yank distinct before affected rows", () => {
    const report = cloneFixture();
    report.lifecycle = {
      ...lifecycle,
      findings: [
        {
          kind: "YANKED",
          scope: "RELEASE",
          source: "registry",
          reasonCodes: [],
        },
      ],
    };
    report.security!.assessmentComplete = false;
    report.security!.assessmentReasons = [];
    const text = stripAnsi(
      formatPackageVulnerabilitiesTerminal(report, { useColors: true }),
    );
    expect(text).toContain("Yanked.");
    expect(text).not.toContain("Deprecated");
    expect(text).toContain("Some advisory results could not be determined.");
    expect(text.indexOf("WARNING:")).toBeGreaterThan(-1);
    expect(text.indexOf("WARNING:")).toBeLessThan(
      text.indexOf(report.security!.vulnerabilities![0]!.osvId!),
    );
  });
  it.each([true, false])(
    "separates support and coverage notices from excluded examples (complete=%s)",
    (complete) => {
      const report = zeroVulnsFixture();
      report.lifecycle = lifecycle;
      Object.assign(report.security!, {
        assessmentComplete: complete,
        nonAffectingVulnerabilityCount: 1,
        allVulnerabilityCount: 1,
        nonAffectingExamples: [
          { id: "GHSA-example", advisoryPublications: [] },
        ],
      });
      const text = formatPackageVulnerabilitiesTerminal(report);
      const notice = complete
        ? "Source: example.org"
        : "Some advisory results could not be determined.";
      expect(text).toContain(
        `${notice}\n\nNon-affecting example: GHSA-example`,
      );
      expect(text).not.toContain("\n\n\n");
    },
  );
  it.each(["END_OF_LIFE", "SUPPORTED", "UNKNOWN", "CONFLICTING"])(
    "respects undated %s with zero matches and incomplete coverage",
    (status) => {
      const report = zeroVulnsFixture();
      report.security!.assessmentComplete = false;
      const upstreamSupport = {
        ...support,
        status,
        endsOn: null,
        securityEvidence: [],
        statusEvidence: [
          {
            source: claim.source,
            observedAt: claim.observedAt,
            authority: "PUBLISHER",
            method: "MANUAL",
            status: "END_OF_LIFE",
          },
        ],
        gaps: [{ source: claim.source, reason: "SECURITY_DATE_UNKNOWN" }],
      };
      report.lifecycle = { ...lifecycle, upstreamSupport };
      const render = (verbose: boolean): string =>
        formatPackageVulnerabilitiesTerminal(report, {
          terminalWidth: 40,
          verbose,
        }).replace(/\s+/g, " ");
      const text = render(false);
      expect(text).toContain("Some advisory results could not be determined.");
      expect(text.includes("fixes may no longer arrive")).toBe(
        status === "END_OF_LIFE",
      );
      expect(text.includes("example.org")).toBe(
        ["END_OF_LIFE", "CONFLICTING"].includes(status),
      );
      if (status === "END_OF_LIFE") {
        expect(text).toContain("support ended. Upstream security fixes");
        expect(text).not.toContain("observed");
        upstreamSupport.stale = true;
        expect(render(false)).toContain("stale, observed 2026-04-08");
        expect(render(false)).toContain("unconfirmed");
        expect(render(false)).not.toContain("fixes may");
      }
      expect(render(true)).toContain(
        "PUBLISHER | MANUAL | END_OF_LIFE | observed",
      );
      expect(
        buildPackageVulnerabilitiesSuccessPayload(report, {
          compactJson: true,
        }),
      ).toMatchObject({
        lifecycle: {
          upstreamSupport: {
            ...upstreamSupport,
            statusEvidence: [
              {
                source: claim.source,
                observedAt: claim.observedAt,
                status: "END_OF_LIFE",
              },
            ],
          },
        },
      });
    },
  );
  it("qualifies stale EOL even when there are no findings", () => {
    const text = formatPackageVulnerabilitiesTerminal({
      ...zeroVulnsFixture(),
      lifecycle: { ...lifecycle, upstreamSupport: { ...support, stale: true } },
    });
    expect(text).toContain("unconfirmed");
    expect(text).toContain("observed 2026-04-08");
    expect(text).toContain("2026-04-07");
    expect(text).not.toContain("support ended");
  });
  it("preserves competing evidence and gaps without assigning a date", () => {
    const upstreamSupport = {
      ...support,
      status: "CONFLICTING",
      endsOn: null,
      securityEvidence: [
        claim,
        { ...claim, source: "second", endsOn: "2027-01-01" },
      ],
      statusEvidence: [
        {
          source: "publisher.example",
          status: "SUPPORTED",
          observedAt: claim.observedAt,
          authority: "PUBLISHER",
          method: "MANUAL",
        },
      ],
      gaps: [{ source: "other", reason: "SCHEDULE_UNAVAILABLE" }],
    };
    const report = {
      ...zeroVulnsFixture(),
      lifecycle: { ...lifecycle, upstreamSupport },
    };
    const text = formatPackageVulnerabilitiesTerminal(report);
    expect(text).toContain("disputed");
    expect(text).toContain("publisher.example");
    expect(text).not.toContain("support ended");
    const verbose = formatPackageVulnerabilitiesTerminal(report, {
      verbose: true,
    });
    for (const fact of [
      "2026-04-07",
      "2027-01-01",
      "PUBLISHER | MANUAL | SUPPORTED",
      "AGGREGATOR",
      "INTEGRATION",
      "SCHEDULE_UNAVAILABLE",
      claim.source,
    ])
      expect(verbose).toContain(fact);
    expect(
      buildPackageVulnerabilitiesSuccessPayload(report, { verbose: true })
        .lifecycle?.upstreamSupport,
    ).toEqual(upstreamSupport);
  });
  it.each(["SUPPORTED", "UNKNOWN", "FUTURE_STATUS"])(
    "keeps %s quiet unless requested",
    (status) => {
      const report = {
        ...zeroVulnsFixture(),
        lifecycle: {
          ...lifecycle,
          upstreamSupport: {
            ...support,
            status,
            product: "Example\x1b[2J",
            endsOn: status === "SUPPORTED" ? "2028-04-30" : null,
          },
        },
      };
      expect(formatPackageVulnerabilitiesTerminal(report)).toBe(
        formatPackageVulnerabilitiesTerminal(zeroVulnsFixture()),
      );
      const verbose = formatPackageVulnerabilitiesTerminal(report, {
        verbose: true,
      });
      expect(verbose).not.toContain(ESC);
      expect(verbose).toContain(
        status === "SUPPORTED"
          ? "security support ends 2028-04-30"
          : "security support is unconfirmed",
      );
    },
  );
  it("omits unmapped support without losing native evidence", () => {
    const report = {
      ...zeroVulnsFixture(),
      lifecycle: { ...lifecycle, upstreamSupport: null },
    };
    expect(
      buildPackageVulnerabilitiesSuccessPayload(report),
    ).not.toHaveProperty("lifecycle");
    expect(
      formatPackageVulnerabilitiesTerminal(report, { verbose: true }),
    ).not.toContain("security support");
  });
});

it("explains reviewed fixes at the disputed finding in short and long lists", () => {
  const sentence =
    "GitHub's reviewed advisory lists this version as fixed, but the project's own advisory still lists it as affected.";
  const reasons = ["REVIEWED_FIX_DISAGREEMENT", "FUTURE_REASON"];
  for (const [hidden, mixed] of [
    [false, false],
    [true, false],
    [true, true],
  ] as const)
    for (const gap of [false, true]) {
      const report = cloneFixture();
      const rows = report.security!.vulnerabilities!;
      const last = rows[rows.length - 1]!;
      if (!hidden) rows.splice(0, rows.length - 1);
      // A long list renders the disputed finding as a row.
      else
        rows.splice(
          1,
          0,
          ...Array.from({ length: 10 }, (_, i) => ({
            ...structuredClone(rows[1]!),
            osvId: `GHSA-fill-${i}`,
          })),
        );
      if (mixed) rows[0]!.assessmentReasons = reasons;
      Object.assign(report.security!, {
        coverageGaps: gap
          ? [
              {
                check: "release",
                reason: "unavailable",
                advisoryId: "GHSA-other",
                message: "Tags unavailable.",
                nextStep: "Retry.",
              },
            ]
          : [],
        assessmentComplete: !gap,
        assessmentStatus: "AFFECTED",
        assessmentReasons: reasons,
        affectedVulnerabilityCount: rows.length,
        allVulnerabilityCount: rows.length,
      });
      Object.assign(last, {
        osvId: hidden ? "GHSA-42h9-826w-cgv3" : "GHSA-3g3m-2fjr-6pw4",
        severityScore: 0.1,
        assessmentComplete: true,
        affectsInspectedVersion: true,
        assessmentStatus: "AFFECTED",
        assessmentReasons: reasons,
      });
      for (const surface of ["cli", "mcp"] as const)
        for (const terminalWidth of [40, 80]) {
          const text = formatPackageVulnerabilitiesTerminal(report, {
            surface,
            terminalWidth,
          }).replace(/\s+/g, " ");
          expect(text.split(sentence)).toHaveLength(mixed ? 3 : 2);
          expect(text).not.toMatch(
            /FUTURE_REASON|incomplete|could not be determined/,
          );
          expect(text.includes("Tags unavailable.")).toBe(gap);
          expect(text.lastIndexOf(sentence)).toBeGreaterThan(
            text.indexOf(last.osvId!),
          );
        }
      expect(
        buildPackageVulnerabilitiesSuccessPayload(report).summary,
      ).toMatchObject({
        assessmentReasons: reasons,
        assessmentStatus: "AFFECTED",
        assessmentComplete: !gap,
      });
    }
});

it("explains an affected dependency even when no direct advisory applies", () => {
  const report = transitiveVulnerabilityFixture();
  report.transitive!.packages[1]!.occurrences[0]!.assessmentReasons = [
    "REVIEWED_FIX_DISAGREEMENT",
    "FUTURE_REASON",
  ];
  for (const surface of ["cli", "mcp"] as const)
    for (const terminalWidth of [40, 80]) {
      const text = formatPackageVulnerabilitiesTerminal(report, {
        surface,
        terminalWidth,
        verbose: true,
      }).replace(/\s+/g, " ");
      expect(
        text.split(
          "GitHub's reviewed advisory lists this version as fixed, but the project's own advisory still lists it as affected.",
        ),
      ).toHaveLength(2);
      expect(text).not.toContain("FUTURE_REASON");
    }
});

it("keeps an affected verdict when a severity filter hides every finding", () => {
  for (const affected of [false, true]) {
    const report = transitiveVulnerabilityFixture();
    report.security!.assessmentStatus = affected ? "AFFECTED" : "NON_AFFECTING";
    Object.assign(report.transitive!, {
      affectedCount: 0,
      totalCount: 0,
      packageCount: 0,
      occurrenceCount: 0,
      packages: [],
    });
    const filter = { minSeverity: "critical" } as const;
    const data = buildPackageVulnerabilitiesSuccessPayload(report, { filter });
    expect(data.summary.total).toBe(0);
    expect(data.summary.affected).toBe(affected ? true : undefined);
    expect(data.summary.assessmentStatus).toBe(
      affected ? "AFFECTED" : undefined,
    );
    expect(data.filter).toEqual(filter);
    for (const surface of ["cli", "mcp"] as const)
      for (const terminalWidth of [40, 80]) {
        const text = formatPackageVulnerabilitiesTerminal(report, {
          filter,
          surface,
          terminalWidth,
        }).replace(/\s+/g, " ");
        expect(text).toContain(
          affected
            ? "This version is affected, but no finding matches the severity filter."
            : "No finding matches the severity filter.",
        );
        expect(text).toContain(
          "No dependency finding matches the severity filter.",
        );
        expect(text).toContain("49 resolved package versions checked.");
        expect(text).toContain(
          `Lower ${surface === "cli" ? "--severity" : "min_severity"} to see lower ratings, or omit it to include unrated findings.`,
        );
        expect(text).not.toMatch(
          /affect this version|0 affected|0 all; AFFECTED/,
        );
      }
  }
});

it("keeps undecided bundled advisories in the headline of an empty severity filter", () => {
  for (const affected of [false, true]) {
    const report = transitiveVulnerabilityFixture();
    report.security!.assessmentStatus = affected ? "AFFECTED" : "NON_AFFECTING";
    report.security!.componentCoverage = [
      {
        component: "libfoo",
        componentVersion: "2.1.0",
        platform: "any",
        unresolvedAdvisoryCount: 2,
        continuingAdvisoryCount: 0,
        reasons: [
          {
            summary: "Fixture summary.",
            nextStep: "Fixture action.",
            progress: "STOPPED",
            advisoryCount: 2,
            advisoryIds: ["CVE-2030-1", "CVE-2030-2"],
          },
        ],
      },
    ];
    for (const surface of ["cli", "mcp"] as const)
      expect(
        formatPackageVulnerabilitiesTerminal(report, {
          filter: { minSeverity: "critical" },
          surface,
        }).replace(/\s+/g, " "),
      ).toMatch(
        /matches the severity filter; GitHits could not determine whether 2 bundled advisories apply\. Lower/,
      );
  }
});

it("distinguishes no affected matches from findings in other scopes", () => {
  const report = transitiveVulnerabilityFixture();
  report.security!.unknownVulnerabilityCount =
    report.security!.allVulnerabilityCount = 1;
  Object.assign(report.transitive!, {
    affectedCount: 0,
    unknownCount: 1,
    totalCount: 1,
    packageCount: 0,
    occurrenceCount: 0,
    packages: [],
  });
  const text = formatPackageVulnerabilitiesTerminal(report, {
    filter: { minSeverity: "high" },
  }).replace(/\s+/g, " ");
  expect(text).toContain("No affected finding matches the severity filter.");
  expect(text).toContain(
    "No affected dependency finding matches the severity filter.",
  );
  expect(text).toContain("--scope unknown");
});

it("only names filters that hide affected advisories", () => {
  const report = cloneFixture();
  Object.assign(report.security!, {
    assessmentReasons: ["REVIEWED_FIX_DISAGREEMENT"],
    assessmentStatus: "AFFECTED",
    vulnerabilities: [],
    affectedVulnerabilityCount: 0,
  });
  for (const surface of ["cli", "mcp"] as const)
    for (const terminalWidth of [40, 80])
      for (const advisoryScope of [
        "affected",
        "all",
        "non_affecting",
        "unknown",
      ] as const)
        for (const minSeverity of ["critical", undefined] as const) {
          const text = formatPackageVulnerabilitiesTerminal(report, {
            surface,
            terminalWidth,
            filter: { minSeverity, advisoryScope, includeWithdrawn: true },
          }).replace(/\s+/g, " ");
          const flags = [
            ...(minSeverity
              ? [surface === "cli" ? "--severity" : "min_severity"]
              : []),
            ...(["non_affecting", "unknown"].includes(advisoryScope)
              ? [surface === "cli" ? "--scope" : "advisory_scope"]
              : []),
          ];
          expect(text).toContain("This version is affected");
          expect(
            text.split(
              "GitHub's reviewed advisory lists this version as fixed, but the project's own advisory still lists it as affected.",
            ),
          ).toHaveLength(2);
          if (flags.length)
            expect(text).toContain(
              "Omit " + flags.join(" and ") + " to see it.",
            );
          else expect(text).not.toContain("See which:");
        }
});

describe("the opening about the package itself and its bundled components", () => {
  const affected = {
    osvId: "GHSA-affected",
    severityScore: 7.5,
    assessmentStatus: "AFFECTED",
    aliases: ["CVE-2030-0005"],
  };
  const settled = {
    osvId: "GHSA-settled",
    severityScore: 9.8,
    assessmentStatus: "NON_AFFECTING",
    affectsInspectedVersion: false,
  };
  const open = (
    advisoryScope: "all" | "non_affecting" | "unknown" | undefined,
    vulnerabilities: object[],
    undecided: string | string[] = "CVE-2030-0009",
    partial?: { affected: number },
  ): string => {
    const report = zeroVulnsFixture();
    Object.assign(report.security!, {
      assessmentStatus: "AFFECTED",
      currentVersionAffected: true,
      affectedVulnerabilityCount: 2,
      regularAffectedVulnerabilityCount: 1,
      vulnerabilities,
      bundledAdvisoryGroups: [
        {
          component: "libfoo",
          componentVersion: "2.1.0",
          platform: "any",
          uncertaintyFlags: [],
          componentAdvisories: [
            { advisoryId: "CVE-2030-0001", severityScore: 8.5 },
          ],
        },
      ],
      componentCoverage: [
        {
          component: "libbar",
          componentVersion: "3.0",
          platform: "any",
          unresolvedAdvisoryCount: [undecided].flat().length,
          continuingAdvisoryCount: 0,
          reasons: [],
          advisoryIds: [undecided].flat(),
        },
      ],
    });
    if (partial) {
      report.paginationComplete = false;
      report.security!.regularAffectedVulnerabilityCount = partial.affected;
    }
    return formatPackageVulnerabilitiesTerminal(report, {
      terminalWidth: 200,
      ...(advisoryScope && { filter: { advisoryScope } }),
    });
  };

  it("counts the severities of affected advisories only", () => {
    const spread =
      "1 advisory affects the package itself (1 high); 1 affects bundled components (1 high).";
    expect(open(undefined, [affected])).toContain(spread);
    expect(open("all", [affected, settled])).toContain(spread);
    // These scopes do not select the affected advisory.
    for (const scope of ["non_affecting", "unknown"] as const)
      expect(open(scope, [settled])).toContain(
        "1 advisory affects the package itself; 1 affects bundled components (1 high).",
      );
  });

  it("counts only advisories not already affected, and says more when all of those are known", () => {
    const more = "whether 1 more bundled advisory applies.";
    const plain = "whether 1 bundled advisory applies.";
    expect(open(undefined, [affected])).toContain(more);
    expect(open("all", [settled, affected])).toContain(more);
    // The package's own advisory, by ID and by alias.
    for (const id of ["GHSA-affected", "CVE-2030-0005"]) {
      const text = open(undefined, [affected], id);
      expect(text).not.toContain("could not determine");
      expect(text).toContain("Use --verbose for files and evidence.");
    }
    expect(open("non_affecting", [settled])).toContain(plain);
  });

  it("leaves out the affected advisories a partial list does hold", () => {
    // By ID and by alias; one more affected advisory was not read, or the
    // list changed while it was.
    for (const id of ["GHSA-affected", "CVE-2030-0005"])
      for (const count of [2, 1])
        expect(
          open(undefined, [affected], [id, "CVE-2030-0009"], {
            affected: count,
          }),
        ).toContain("whether 1 bundled advisory applies.");
  });
});

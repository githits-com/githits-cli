import { expect, it } from "bun:test";
import type { VulnerabilityReport } from "@githits/core-internal";
import { formatPackageVulnerabilitiesTerminal } from "./package-vulnerabilities-response.js";

/** The less severe component comes first, as a service may send it. */
const COMPONENTS = [
  { component: "zlib", version: "1.2", id: "CVE-2030-0001", score: 5.3 },
  { component: "OpenSSL", version: "3.0", id: "CVE-2030-0002", score: 9.8 },
] as const;

function report(fixes: Record<string, string | null>): VulnerabilityReport {
  return {
    package: { registry: "NPM", name: "demo", version: "1.0.0" },
    bundled: {
      vulnerabilities: COMPONENTS.map(({ id }) => ({
        osvId: id,
        summary: `Title of ${id}`,
      })),
    },
    related: {
      totalCount: 3,
      vulnerabilities: ["CVE-2030-0011", "CVE-2030-0012", undefined].map(
        (osvId) => ({
          osvId,
          relationship: "RELATED",
          summary: `Related ${osvId ?? "without an ID"}`,
          severityScore: 7.1,
          affectedVersionRanges: ["<3"],
          affectedVersionRangesCount: 1,
          affectedVersionRangesTruncated: false,
          publishedAt: "2026-08-20T00:00:00Z",
          assessmentStatus: "NOT_ASSESSED",
          assessmentReasons: ["RELATED_APPLICABILITY_UNPROVED"],
          verifiedSourceFix: osvId?.endsWith("12")
            ? { version: "1.2#3", candidateSourceSha: "abc", fixSha: "def" }
            : undefined,
        }),
      ),
    },
    security: {
      assessmentStatus: "AFFECTED",
      assessmentComplete: false,
      assessmentReasons: [],
      coverageGaps: ["CVE-2030-0011", "CVE-2030-0012"].map((advisoryId) => ({
        reason: "related_scope",
        message: "The scope is unproved.",
        nextStep: "Check the release.",
        advisoryId,
        progress: "stopped",
      })),
      upgradePaths: [],
      currentVersionAffected: true,
      affectedVulnerabilityCount: 2,
      regularAffectedVulnerabilityCount: 0,
      nonAffectingVulnerabilityCount: 0,
      unknownVulnerabilityCount: 0,
      vulnerabilities: [],
      bundledAdvisoryGroups: COMPONENTS.map(
        ({ component, version, id, score }) => ({
          component,
          componentVersion: version,
          platform: "any",
          uncertaintyFlags: [],
          artifactPath: "demo.node",
          matchBasis: "VERIFIED_NATIVE_IDENTITY",
          advisoryCount: 1,
          componentAdvisories: [
            {
              advisoryId: id,
              severityScore: score,
              severityType: "CVSS_V3",
              severityBand: score > 9 ? "CRITICAL" : "MEDIUM",
            },
          ],
          componentSeveritySummary: {
            highestScore: score,
            critical: score > 9 ? 1 : 0,
            high: 0,
            medium: score > 9 ? 0 : 1,
            low: 0,
            unscored: 0,
          },
        }),
      ),
      bundledUpgradeGuidance: {
        status: "NO_NEWER_STABLE_RELEASE",
        candidates: [],
        coverageGaps: [],
        upstreamReleases: COMPONENTS.map(({ component, id }) => ({
          component,
          advisoryIds: [id],
          newestRelease: "9.0",
          fixedRelease: fixes[component] ?? null,
          checkedAt: "2026-12-15T00:00:00Z",
        })),
      },
    },
  } as unknown as VulnerabilityReport;
}

const render = (fixes: Record<string, string | null>, verbose: boolean) =>
  formatPackageVulnerabilitiesTerminal(report(fixes), {
    surface: "cli",
    verbose,
    terminalWidth: 80,
    requestedVersion: "1.0.0",
  });

// Written by the formatter before batches shared its functions.
const EXPECTED = {
  none: {
    compact: `demo @ 1.0.0 | npm
2 advisories affect bundled components (1 critical, 1 medium); none are known to
affect the package itself.
No upgrade is available: there is no newer stable demo release.

Affected bundled components
  OpenSSL 3.0: 1 advisory, 1 critical (highest 9.8)
    IDs: CVE-2030-0002
  zlib 1.2: 1 advisory, 1 medium (highest 5.3)
    IDs: CVE-2030-0001
  No fix yet: OpenSSL has none through 9.0
  No fix yet: zlib has none through 9.0

Related vulnerabilities (package applicability unproved)
  The scope is unproved. Check the release.
    IDs: CVE-2030-0011, CVE-2030-0012

  high  2026-08-20
    Related without an ID
    affected <3

  high  CVE-2030-0011  2026-08-20
    Related CVE-2030-0011
    affected <3

  high  CVE-2030-0012  2026-08-20
    Related CVE-2030-0012
    affected <3
    Upstream fix verified in vcpkg source: 1.2#3

Use --verbose for files and evidence.
Use --details for full advisory texts, except for bundled components.
`,
    verbose: `demo @ 1.0.0 | npm
2 advisories affect bundled components (1 critical, 1 medium); none are known to
affect the package itself.
No upgrade is available: there is no newer stable demo release.

Affected bundled components
  OpenSSL 3.0 (any platform) | 1 advisory: 1 critical (highest 9.8) | identified
  from the binary | artifact demo.node
    CVE-2030-0002 | critical 9.8
      Title of CVE-2030-0002
  Upstream OpenSSL releases (checked 2026-12-15)
    No fix yet: CVE-2030-0002 (newest release 9.0)
    Upgrade: no newer stable demo release
  zlib 1.2 (any platform) | 1 advisory: 1 medium (highest 5.3) | identified from
  the binary | artifact demo.node
    CVE-2030-0001 | medium 5.3
      Title of CVE-2030-0001
  Upstream zlib releases (checked 2026-12-15)
    No fix yet: CVE-2030-0001 (newest release 9.0)
    Upgrade: no newer stable demo release

Related vulnerabilities (package applicability unproved)
  The scope is unproved. Check the release.
    IDs: CVE-2030-0011, CVE-2030-0012

  high  2026-08-20
    Related without an ID
    affected     <3
    severity     7.1 (CVSS)

  high  CVE-2030-0011  2026-08-20
    Related CVE-2030-0011
    affected     <3
    severity     7.1 (CVSS)

  high  CVE-2030-0012  2026-08-20
    Related CVE-2030-0012
    affected     <3
    Upstream fix verified in vcpkg source: 1.2#3
    source SHA   abc
    fix SHA      def
    severity     7.1 (CVSS)

Use --details for full advisory texts, except for bundled components.
`,
  },
  some: {
    compact: `demo @ 1.0.0 | npm
2 advisories affect bundled components (1 critical, 1 medium); none are known to
affect the package itself.
No upgrade is available: there is no newer stable demo release.

Affected bundled components
  OpenSSL 3.0: 1 advisory, 1 critical (highest 9.8)
    IDs: CVE-2030-0002
  zlib 1.2: 1 advisory, 1 medium (highest 5.3)
    Upstream: 1 fixed in 1.3
    IDs: CVE-2030-0001
  No fix yet: OpenSSL has none through 9.0

Related vulnerabilities (package applicability unproved)
  The scope is unproved. Check the release.
    IDs: CVE-2030-0011, CVE-2030-0012

  high  2026-08-20
    Related without an ID
    affected <3

  high  CVE-2030-0011  2026-08-20
    Related CVE-2030-0011
    affected <3

  high  CVE-2030-0012  2026-08-20
    Related CVE-2030-0012
    affected <3
    Upstream fix verified in vcpkg source: 1.2#3

Use --verbose for files and evidence.
Use --details for full advisory texts, except for bundled components.
`,
    verbose: `demo @ 1.0.0 | npm
2 advisories affect bundled components (1 critical, 1 medium); none are known to
affect the package itself.
No upgrade is available: there is no newer stable demo release.

Affected bundled components
  OpenSSL 3.0 (any platform) | 1 advisory: 1 critical (highest 9.8) | identified
  from the binary | artifact demo.node
    CVE-2030-0002 | critical 9.8
      Title of CVE-2030-0002
  Upstream OpenSSL releases (checked 2026-12-15)
    No fix yet: CVE-2030-0002 (newest release 9.0)
    Upgrade: no newer stable demo release
  zlib 1.2 (any platform) | 1 advisory: 1 medium (highest 5.3) | identified from
  the binary | artifact demo.node
    CVE-2030-0001 | medium 5.3
      Title of CVE-2030-0001
  Upstream zlib releases (checked 2026-12-15)
    Fixed in 1.3: CVE-2030-0001
    Upgrade: no newer stable demo release

Related vulnerabilities (package applicability unproved)
  The scope is unproved. Check the release.
    IDs: CVE-2030-0011, CVE-2030-0012

  high  2026-08-20
    Related without an ID
    affected     <3
    severity     7.1 (CVSS)

  high  CVE-2030-0011  2026-08-20
    Related CVE-2030-0011
    affected     <3
    severity     7.1 (CVSS)

  high  CVE-2030-0012  2026-08-20
    Related CVE-2030-0012
    affected     <3
    Upstream fix verified in vcpkg source: 1.2#3
    source SHA   abc
    fix SHA      def
    severity     7.1 (CVSS)

Use --details for full advisory texts, except for bundled components.
`,
  },
} as const;
const FIXES = { none: {}, some: { zlib: "1.3" } } as const;

for (const fixes of ["none", "some"] as const)
  for (const view of ["compact", "verbose"] as const)
    it(`keeps the ${view} single report byte for byte with ${fixes} of its components fixed upstream`, () => {
      expect(render(FIXES[fixes], view === "verbose")).toBe(
        EXPECTED[fixes][view],
      );
    });

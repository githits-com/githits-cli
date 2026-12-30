import { describe, expect, it, mock } from "bun:test";
import type { PackageUpgradeReviewResponse } from "@githits/core-internal";
import { createMockPackageIntelligenceService } from "../services/test-helpers.js";
import expressChangelog from "./fixtures/upgrade-review-express-changelog.json";
import type { LeanChangelogStatement } from "./package-changelog-response.js";
import { normaliseChangelogStatements } from "./package-changelog-response.js";
import type { UpgradeChangelogSelection } from "./package-upgrade-review-request.js";
import { buildPackageUpgradeReviewRequest } from "./package-upgrade-review-request.js";
import type {
  UpgradeChangelog,
  UpgradeReview,
  UpgradeReviewResponse,
} from "./package-upgrade-review-response.js";
import {
  buildPackageUpgradeReview,
  formatPackageUpgradeReviewTerminal,
  renderUpgradeReview,
} from "./package-upgrade-review-response.js";

const ANSI_SGR_PATTERN = new RegExp(
  `${String.fromCharCode(27)}\\[[0-9;]*m`,
  "g",
);

function stripAnsi(text: string): string {
  return text.replace(ANSI_SGR_PATTERN, "");
}

const backendResponse: PackageUpgradeReviewResponse = {
  summary: {
    total: 1,
    withUnknowns: 1,
    withAddedAdvisories: 1,
    withDirectDependencyChanges: 1,
    withTransitiveVulnerabilityAdditions: 1,
  },
  reviews: [
    {
      registry: "NPM",
      name: "zod",
      currentVersion: "4.3.6",
      targetVersion: "4.4.3",
      latestVersion: "4.4.3",
      versionDelta: "MINOR",
      security: {
        current: {
          version: "4.3.6",
          deprecated: false,
          affectedCount: 0,
          nonAffectingCount: 0,
          allCount: 0,
          advisories: [],
        },
        target: {
          version: "4.4.3",
          deprecated: true,
          deprecationReason: "bad release",
          affectedCount: 1,
          nonAffectingCount: 0,
          allCount: 1,
          advisories: [],
        },
        added: [
          {
            id: "GHSA-new",
            aliases: [],
            summary: "new advisory",
            severity: 7.5,
            severityLabel: "HIGH",
            fixedIn: ["4.4.4"],
            isMalicious: false,
          },
        ],
        removed: [],
        notAddressed: [],
        fixed: [],
        introduced: [],
        unchanged: [],
        transitive: {
          currentAffected: 0,
          targetAffected: 1,
          introducedPackages: ["NPM:left-pad"],
          fixedPackages: [],
          introducedPackageDetails: {
            entries: [
              {
                id: "npm:left-pad",
                registry: "NPM",
                name: "left-pad",
                versions: ["1.0.0"],
                affectedCount: 1,
                maxSeverityScore: 4,
                maxSeverityLabel: "MEDIUM",
                advisoryIds: ["GHSA-transitive"],
              },
            ],
            totalCount: 2,
            truncated: true,
          },
          fixedPackageDetails: { entries: [], totalCount: 0, truncated: false },
          stillAffectedPackageDetails: {
            entries: [],
            totalCount: 0,
            truncated: false,
          },
        },
      },
      changelog: {
        source: "RELEASES",
        entries: [
          {
            version: "4.4.3",
            bodyPreview: "Breaking: removed an API.",
            headline: "Breaking: removed an API.",
          },
        ],
        sampledEntries: [],
        totalEntries: 1,
        totalEntriesWithBodies: 1,
        truncated: false,
        hasReleaseNoteBodies: true,
        statements: {
          totalCount: 0,
          matchingCount: 0,
          items: [],
          coverage: [
            {
              version: "4.4.3",
              status: "CLASSIFIED",
              statementsTotal: 0,
              statementsAssessed: 0,
              statementsNotAssessed: 0,
              statementsNoImpact: 0,
              statementsUnclassified: 0,
            },
          ],
        },
        riskCoverage: {
          versionsClassified: 0,
          versionsNotAssessed: 0,
          versionsWithoutNotes: 0,
          versionsUnparseable: 0,
          unitsNoImpact: 0,
          itemsMustActConfident: 0,
          itemsMustActAmbiguous: 0,
          itemsShouldKnowConfident: 0,
          itemsShouldKnowAmbiguous: 0,
          itemsUnclassified: 0,
        },
      },
      compatibility: { peerDependencyChanges: [], notes: [] },
      dependencyChanges: {
        direct: {
          added: [
            {
              name: "left-pad",
              registry: "NPM",
              version: "1.0.0",
              fromVersions: [],
              toVersions: ["1.0.0"],
              type: "RUNTIME",
            },
          ],
          removed: [],
          changed: [],
        },
        transitive: { added: [], removed: [], changed: [] },
      },
      dependencyIssues: {
        currentTotal: 0,
        targetTotal: 1,
        introducedDeprecated: ["npm:left-pad@1.0.0"],
        introducedDuplicates: [],
        introducedConflicts: [],
        introducedOutdated: [],
      },
      unknowns: ["changelog evidence incomplete"],
      unknownDetails: [
        {
          section: "CHANGELOG",
          code: "incomplete",
          message: "changelog evidence incomplete",
        },
      ],
    },
  ],
};

function formatterReview(
  overrides: Partial<UpgradeReview> = {},
): UpgradeReview {
  const review = backendResponse.reviews[0]!;
  const transitive = review.security.transitive!;
  const normalizeEntry = (
    entry: NonNullable<typeof review.changelog.entries>[number],
  ): NonNullable<UpgradeReview["changelog"]["entries"]>[number] => ({
    ...entry,
    version: entry.version ?? null,
  });
  return {
    ...review,
    lifecycle: undefined,
    unknowns: review.unknowns,
    registry: "npm",
    versionDelta: "minor",
    security: {
      ...review.security,
      transitive: {
        ...transitive,
        introducedPackageDetails: transitive.introducedPackageDetails.entries,
        fixedPackageDetails: transitive.fixedPackageDetails.entries,
        stillAffectedPackageDetails:
          transitive.stillAffectedPackageDetails.entries,
        introducedPackageDetailsTotalCount:
          transitive.introducedPackageDetails.totalCount,
        introducedPackageDetailsTruncated:
          transitive.introducedPackageDetails.truncated,
        fixedPackageDetailsTotalCount:
          transitive.fixedPackageDetails.totalCount,
        fixedPackageDetailsTruncated: transitive.fixedPackageDetails.truncated,
        stillAffectedPackageDetailsTotalCount:
          transitive.stillAffectedPackageDetails.totalCount,
        stillAffectedPackageDetailsTruncated:
          transitive.stillAffectedPackageDetails.truncated,
      },
    },
    changelog: {
      ...review.changelog,
      riskCoverage: { ...review.changelog.riskCoverage },
      statements: {
        ...normaliseChangelogStatements(review.changelog.statements!),
        selection: "focused",
      },
      source: "releases",
      fallback: undefined,
      entries: review.changelog.entries!.map(normalizeEntry),
      sampledEntries: review.changelog.sampledEntries!.map(normalizeEntry),
    },
    ...overrides,
  };
}

function formatterResponse(
  reviews: UpgradeReview[] = [formatterReview()],
): UpgradeReviewResponse {
  return {
    summary: {
      ...backendResponse.summary,
      total: reviews.length,
    },
    reviews,
  };
}

describe("package upgrade review response", () => {
  it("shows two confirmed target advisories and one attributed link per finding in compact text", () => {
    const review = formatterReview();
    const url = "https://example.com/security/target-original";
    const publication = {
      advisoryId: "TARGET-HIGH",
      originalId: "TARGET-HIGH",
      sourcePublisher: "OSV",
    };
    review.security.current = {
      ...review.security.current!,
      assessmentStatus: "UNKNOWN",
      unknownVulnerabilityCount: 1,
    };
    review.security.target = {
      ...review.security.target!,
      affectedCount: 4,
      advisories: [
        { id: "TARGET-A-LOW", severity: 3, severityLabel: "low" },
        { id: "TARGET-C-MEDIUM", severity: 6.9, severityLabel: "medium" },
        {
          id: "TARGET-HIGH",
          severityLabel: "high",
          advisoryPublications: [
            {
              ...publication,
              advisoryId: "OTHER",
              url: "https://example.com/other",
            },
            { ...publication, url: "ftp://example.com/unsupported" },
            { ...publication, url },
            {
              ...publication,
              url: "https://example.com/security/extra-original",
            },
          ],
        },
        { id: "TARGET-MALICIOUS", isMalicious: true },
      ],
    };
    review.security.notAddressed = [
      { id: "UNVERIFIED-ON-TARGET", severity: 10 },
    ];
    const partial = formatterReview({ targetVersion: "5.0.0" });
    partial.security.target = {
      ...partial.security.target!,
      affectedCount: 0,
      assessmentStatus: "UNKNOWN",
      advisories: [],
    };
    const batch = formatterResponse([review, partial]);
    const output = formatPackageUpgradeReviewTerminal(batch, {
      terminalWidth: 72,
    });
    const words = output.replace(/\s+/gu, " ");
    expect(words).toContain(
      "Open on target: TARGET-MALICIOUS malicious, TARGET-HIGH high [1] (+2 more confirmed)",
    );
    expect(words).toContain("1 without a verified fix / 1 ->");
    expect(words).toContain("target: assessment incomplete");
    expect(output.split("Open on target:")).toHaveLength(2);
    expect(output.split(url)).toHaveLength(2);
    for (const omitted of [
      "UNVERIFIED-ON-TARGET",
      "TARGET-C-MEDIUM",
      "TARGET-A-LOW",
      "example.com/other",
      "unsupported",
      "extra-original",
    ]) {
      expect(output).not.toContain(omitted);
    }
    expect(
      formatPackageUpgradeReviewTerminal(batch, { verbose: true }),
    ).not.toContain("Open on target:");
  });

  it("keeps the fixed release and repeated transitive advisory tied to one publication", async () => {
    const backend = structuredClone(backendResponse);
    const security = backend.reviews[0]!.security;
    const fixed = security.added.pop()!;
    fixed.fixedIn = ["4.4.3"];
    const urls = {
      shared: "https://example.com/security/shared",
      maintainer: "https://example.com/security/maintainer",
    };
    fixed.advisoryPublications = [
      {
        advisoryId: fixed.id!,
        originalId: fixed.id!,
        sourcePublisher: "OSV",
        url: urls.shared,
      },
      {
        advisoryId: fixed.id!,
        originalId: "RUSTSEC-other",
        sourcePublisher: "OSV",
        url: urls.maintainer,
      },
    ];
    security.removed.push(fixed);
    const packageRow =
      security.transitive!.introducedPackageDetails.entries[0]!;
    packageRow.name = "工具箱";
    packageRow.advisoryPublications = [
      {
        ...fixed.advisoryPublications[0]!,
        advisoryId: packageRow.advisoryIds[0]!,
      },
      { ...fixed.advisoryPublications[0]!, advisoryId: "UNLISTED" },
    ];
    security.transitive!.stillAffectedPackageDetails = {
      entries: [packageRow],
      totalCount: 1,
      truncated: false,
    };
    const service = createMockPackageIntelligenceService({
      packageUpgradeReview: async () => backend,
    });
    const request = buildPackageUpgradeReviewRequest({
      registry: "npm",
      packageName: "zod",
      currentVersion: "4.3.6",
      targetVersion: "4.4.3",
    });
    const response = await buildPackageUpgradeReview(
      service,
      request.packages,
      request.options,
    );
    expect(
      response.reviews[0]?.security.removed[0]?.advisoryPublications,
    ).toEqual(fixed.advisoryPublications);
    const output = formatPackageUpgradeReviewTerminal(response);
    expect(output).toContain("Fixed direct advisories");
    expect(output).toContain("GHSA-new high(7.5) [1,2]");
    expect(output).toContain("fixed in 4.4.3");
    expect(output).toContain("npm:工具箱@1.0.0 | 1 affected, highest 4 medium");
    expect(
      formatPackageUpgradeReviewTerminal(response, { terminalWidth: 50 }),
    ).toContain("    - npm:工具箱@1.0.0\n      1 affected, highest 4 medium");
    expect(
      output.split("Advisories: GHSA-transitive [1], UNLISTED [1]"),
    ).toHaveLength(3);
    expect(output).toContain(`[2] RUSTSEC-other (OSV) - ${urls.maintainer}`);
    expect(output.split(urls.shared)).toHaveLength(2);
  });

  it("indents compact batch guides and wrapped labels beneath their package row", () => {
    const row = formatterReview({
      migrationGuides: [
        {
          url: "https://example.com/migrate",
          label: "Version 5 migration notes",
        },
      ],
    });
    const text = formatPackageUpgradeReviewTerminal(
      formatterResponse([row, formatterReview({ name: "other" })]),
      { terminalWidth: 60 },
    );
    expect(text).toMatch(
      /^ {4}Migration guide available at https:\/\/example.com\/migrate$/m,
    );
    expect(text).toMatch(/^ {6}\(Version 5 migration notes\)$/m);
  });

  for (const surface of ["cli", "mcp"] as const) {
    for (const batch of [false, true]) {
      for (const verbose of [false, true]) {
        it(`renders each migration guide once on ${surface} (batch=${batch}, verbose=${verbose})`, () => {
          const guides = [
            { url: "https://example.com/migrate", label: "Version 5 changes" },
            { url: "https://example.com/upgrade", label: "Upgrade guide" },
          ];
          const row = formatterReview({ migrationGuides: guides });
          const response = formatterResponse(
            batch ? [row, formatterReview({ name: "other" })] : [row],
          );
          const text = formatPackageUpgradeReviewTerminal(response, {
            surface,
            verbose,
          });
          for (const guide of guides) {
            expect(text.split(guide.url)).toHaveLength(2);
          }
          expect(text).toContain(
            "Migration guide available at https://example.com/migrate (Version 5 changes)",
          );
          expect(text).not.toContain("(Upgrade guide)");
        });
      }
    }
  }

  for (const migrationGuides of [[], undefined]) {
    it(`renders no migration-guide placeholder when guides are ${migrationGuides ? "empty" : "absent"}`, () => {
      const row = formatterReview({ migrationGuides });
      for (const reviews of [
        [row],
        [row, formatterReview({ name: "other" })],
      ]) {
        expect(
          formatPackageUpgradeReviewTerminal(formatterResponse(reviews)),
        ).not.toContain("Migration guide");
      }
    });
  }

  it("uses backend aggregate upgrade reviews and normalizes enum casing", async () => {
    const packageUpgradeReview = mock((_params: unknown) =>
      Promise.resolve(backendResponse),
    );
    const packageVulnerabilities = mock(() =>
      Promise.reject(new Error("unused")),
    );
    const packageUpgradeDependencyProbe = mock(() =>
      Promise.reject(new Error("unused")),
    );
    const request = buildPackageUpgradeReviewRequest({
      registry: "npm",
      packageName: "zod",
      currentVersion: "4.3.6",
      targetVersion: "4.4.3",
      includeDependencyIssues: true,
    });
    const service = createMockPackageIntelligenceService({
      packageUpgradeReview: packageUpgradeReview as never,
      packageVulnerabilities: packageVulnerabilities as never,
      packageUpgradeDependencyProbe: packageUpgradeDependencyProbe as never,
    });

    const response = await buildPackageUpgradeReview(
      service,
      request.packages,
      request.options,
    );

    expect(packageUpgradeReview).toHaveBeenCalledTimes(1);
    expect(packageVulnerabilities).not.toHaveBeenCalled();
    expect(packageUpgradeDependencyProbe).not.toHaveBeenCalled();
    expect(packageUpgradeReview.mock.calls[0]?.[0]).toMatchObject({
      packages: [
        {
          registry: "NPM",
          name: "zod",
          currentVersion: "4.3.6",
          targetVersion: "4.4.3",
        },
      ],
      includeTransitiveSecurity: true,
      includeDependencyIssues: true,
      changelogLimit: 20,
    });
    expect(response.reviews[0]).toMatchObject({
      registry: "npm",
      versionDelta: "minor",
      security: {
        added: [{ severityLabel: "high" }],
        transitive: {
          introducedPackages: ["npm:left-pad"],
          introducedPackageDetails: [
            { registry: "npm", maxSeverityLabel: "medium" },
          ],
          introducedPackageDetailsTotalCount: 2,
          introducedPackageDetailsTruncated: true,
        },
      },
      changelog: { source: "releases" },
      dependencyChanges: {
        direct: { added: [{ registry: "npm", type: "runtime" }] },
      },
    });
  });

  it("formats grouped evidence without assessment language", async () => {
    const request = buildPackageUpgradeReviewRequest({
      registry: "npm",
      packageName: "zod",
      currentVersion: "4.3.6",
      targetVersion: "4.4.3",
      includeDependencyIssues: true,
    });
    const service = createMockPackageIntelligenceService({
      packageUpgradeReview: mock(() =>
        Promise.resolve(backendResponse),
      ) as never,
    });

    const response = await buildPackageUpgradeReview(
      service,
      request.packages,
      request.options,
    );
    const text = formatPackageUpgradeReviewTerminal(response);
    const words = text.replace(/\s+/gu, " ");
    const direct =
      "Direct: 0 affected -> 1 affected | 0 fixed | 1 added | 0 without a verified fix";
    const transitive =
      "Transitive: 0 affected packages -> 1 | 0 fixed | 2 added | 0 still affected";

    expect(text.startsWith("Upgrade review - 1 package")).toBe(true);
    expect(text).not.toContain("pkg_upgrade_review");
    expect(text).toContain("npm:zod 4.3.6 -> 4.4.3 (minor)");
    expect(text).toContain("Security");
    expect(words).toContain(direct);
    expect(words).toContain(transitive);
    expect(text).toContain("Added direct advisories");
    expect(text).toContain("Added transitive vulnerable packages");
    expect(words.indexOf(direct)).toBeLessThan(words.indexOf(transitive));
    expect(words.indexOf(transitive)).toBeLessThan(
      words.indexOf("Added direct advisories"),
    );
    expect(text.indexOf("Added direct advisories")).toBeLessThan(
      text.indexOf("Added transitive vulnerable packages"),
    );
    expect(text).toContain("+1 more not returned by backend page");
    expect(text).toContain("Target: deprecated: bad release");
    expect(text).toContain("Changelog statements");
    expect(text).toContain("Dependencies");
    expect(text).toContain("Direct: 1 added | 0 removed | 0 changed");
    expect(text).toContain("Dependency issues");
    expect(text).toContain("Introduced deprecated\n    - npm:left-pad@1.0.0");
    expect(text).toContain("Unknown evidence");
    expect(text).not.toContain("recommendation");
    expect(text).not.toContain("risk level");
  });

  it("groups batch evidence in a stable aggregate order", () => {
    const first = formatterReview();
    const second = {
      ...first,
      name: "express",
      security: { ...first.security, transitive: undefined },
      unknowns: [],
    };
    const response = formatterResponse([first, second]);
    const text = formatPackageUpgradeReviewTerminal(response, {
      terminalWidth: 80,
      verbose: true,
    });

    expect(
      text.startsWith("Upgrade review - 2 packages\nAcross packages: "),
    ).toBe(true);
    const aggregateClauses = [
      "1 with reported unknowns",
      "1 with added direct vulnerabilities",
      "1 with added transitive vulnerabilities",
      "1 without transitive security evidence",
      "1 with direct dependency changes",
    ];
    const compactAggregate = text.replace(/\s+/g, " ");
    let previousClause = -1;
    for (const clause of aggregateClauses) {
      const index = compactAggregate.indexOf(clause);
      expect(index).toBeGreaterThan(previousClause);
      previousClause = index;
    }
    expect(text.indexOf("Security")).toBeLessThan(
      text.indexOf("Changelog statements"),
    );
    expect(text.indexOf("Unknown evidence")).toBeLessThan(
      text.indexOf("Changelog statements"),
    );
  });

  it("omits the batch line for zero and one review", () => {
    const empty = formatPackageUpgradeReviewTerminal({
      summary: backendResponse.summary,
      reviews: [],
    });
    expect(empty).toBe("Upgrade review - 0 packages\n");
    const single = formatPackageUpgradeReviewTerminal({
      summary: backendResponse.summary,
      reviews: [formatterReview()],
    });
    expect(single).not.toContain("Across packages:");
  });

  it("renders zero-valued dependency issues and omits undefined evidence", () => {
    const base = formatterReview();
    const zero = formatPackageUpgradeReviewTerminal({
      summary: backendResponse.summary,
      reviews: [
        {
          ...base,
          dependencyIssues: {
            currentTotal: 2,
            targetTotal: 2,
            introducedDeprecated: [],
            introducedDuplicates: [],
            introducedConflicts: [],
            introducedOutdated: [],
          },
        },
      ],
    });
    expect(zero).toContain(
      "none introduced | current total: 2 | target total: 2",
    );
    const omitted = formatPackageUpgradeReviewTerminal({
      summary: backendResponse.summary,
      reviews: [{ ...base, dependencyIssues: undefined }],
    });
    expect(omitted).not.toContain("Dependency issues");
  });

  it("preserves defined zero-valued dependency changes and omits undefined evidence", () => {
    const base = formatterReview();
    const zero = formatPackageUpgradeReviewTerminal({
      summary: backendResponse.summary,
      reviews: [
        {
          ...base,
          dependencyChanges: {
            direct: { added: [], removed: [], changed: [] },
            transitive: { added: [], removed: [], changed: [] },
          },
        },
      ],
    });
    expect(zero).toContain("Dependencies");
    expect(zero).toContain("Direct: 0 added | 0 removed | 0 changed");
    expect(zero).toContain("Transitive: 0 added | 0 removed | 0 changed");
    expect(zero).not.toContain("Direct added");
    expect(zero).not.toContain("Transitive added");

    const omitted = formatPackageUpgradeReviewTerminal({
      summary: backendResponse.summary,
      reviews: [{ ...base, dependencyChanges: undefined }],
    });
    expect(omitted).not.toContain("Dependencies");
  });

  it("omits missing deprecation metadata without hiding missing target security", () => {
    const row = formatterReview();
    row.security.target = undefined;
    const single = formatPackageUpgradeReviewTerminal(formatterResponse([row]));
    expect(single).not.toContain("Deprecation");
    expect(single).toContain("-> unknown affected");
    const batch = formatPackageUpgradeReviewTerminal(
      formatterResponse([row, formatterReview()]),
    );
    expect(batch).not.toContain("deprecation unknown");
    expect(batch).toContain("target assessment unavailable");
  });

  it("groups dependency issue locators as bounded bullets", () => {
    const base = formatterReview();
    const deprecated = Array.from(
      { length: 12 },
      (_, index) => `npm:deprecated-${index + 1}@1.0.0`,
    );
    const duplicates = Array.from(
      { length: 12 },
      (_, index) => `npm:duplicate-${index + 1}@1.0.0`,
    );
    const conflicts = Array.from(
      { length: 12 },
      (_, index) => `npm:conflict-${index + 1}@1.0.0`,
    );
    const outdated = Array.from(
      { length: 12 },
      (_, index) => `npm:outdated-${index + 1}@1.0.0`,
    );
    const dependencyIssues = {
      currentTotal: 0,
      targetTotal: 48,
      introducedDeprecated: deprecated,
      introducedDuplicates: duplicates,
      introducedConflicts: conflicts,
      introducedOutdated: outdated,
    };
    const text = formatPackageUpgradeReviewTerminal(
      {
        summary: backendResponse.summary,
        reviews: [
          {
            ...base,
            dependencyIssues,
          },
        ],
      },
      { terminalWidth: 80 },
    );
    const compactSection = text.slice(text.indexOf("Dependency issues"));
    expect(compactSection).toContain(
      "  48 introduced | current total: 0 | target total: 48",
    );
    expect(compactSection).toContain(
      "Introduced deprecated\n    - npm:deprecated-1@1.0.0",
    );
    expect(compactSection).toContain("    - ... +7 more with verbose output");
    expect(compactSection).not.toContain("npm:deprecated-6@1.0.0");
    expect(compactSection).toContain(
      "Introduced duplicates\n    - npm:duplicate-1@1.0.0",
    );
    expect(compactSection).toContain("    - ... +7 more with verbose output");
    expect(compactSection).not.toContain("npm:duplicate-6@1.0.0");
    expect(
      compactSection.split("\n").filter((line) => line.startsWith("    - ")),
    ).toHaveLength(24);

    const verbose = formatPackageUpgradeReviewTerminal(
      {
        summary: backendResponse.summary,
        reviews: [{ ...base, dependencyIssues }],
      },
      { terminalWidth: 80, verbose: true },
    );
    const verboseSection = verbose.slice(verbose.indexOf("Dependency issues"));
    expect(verboseSection).not.toContain("more with verbose output");
    expect(verboseSection).toContain("npm:deprecated-12@1.0.0");
    expect(verboseSection).toContain("npm:duplicate-12@1.0.0");
    expect(verboseSection).toContain("npm:conflict-12@1.0.0");
    expect(verboseSection).toContain("npm:outdated-12@1.0.0");
    expect(
      verboseSection.split("\n").filter((line) => line.startsWith("    - ")),
    ).toHaveLength(48);
  });

  it("wraps prose at the configured width without splitting locators", () => {
    const long = formatPackageUpgradeReviewTerminal(
      formatterResponse([
        {
          ...formatterReview(),
          changelog: {
            ...formatterReview().changelog,
            entries: [
              {
                ...formatterReview().changelog.entries![0]!,
                htmlUrl: "https://example.com/releases/4.4.3",
              },
            ],
          },
          unknownDetails: [
            {
              section: "SECURITY",
              code: "incomplete",
              message:
                "This is a deliberately long evidence limitation that should wrap beneath its bullet while preserving the backend wording.",
            },
          ],
        },
      ]),
      { terminalWidth: 30 },
    );
    const gap = long.split("Unknown evidence\n")[1]!.split("\n\n")[0]!;
    const [first, ...continuation] = gap.split("\n");
    expect(first).toStartWith("  - security: ");
    expect(continuation.length).toBeGreaterThan(0);
    expect(continuation.every((line) => line.startsWith("    "))).toBe(true);
    expect(gap.replace(/\s+/g, " ")).toContain(
      "wrap beneath its bullet while preserving the backend wording.",
    );
    expect(long).toContain("GHSA-new");
    expect(long).toContain("npm:left-pad@1.0.0");
    expect(long).toContain("https://example.com/releases/4.4.3");
    const narrow = formatPackageUpgradeReviewTerminal(formatterResponse(), {
      terminalWidth: 1,
    });
    expect(narrow).toContain("Upgrade review - 1 package");
  });

  it("passes min_severity=low as an unfiltered backend request", async () => {
    const packageUpgradeReview = mock((_params: unknown) =>
      Promise.resolve(backendResponse),
    );
    const request = buildPackageUpgradeReviewRequest({
      registry: "npm",
      packageName: "zod",
      currentVersion: "4.3.6",
      targetVersion: "4.4.3",
      minSeverity: "low",
    });
    const service = createMockPackageIntelligenceService({
      packageUpgradeReview: packageUpgradeReview as never,
    });

    await buildPackageUpgradeReview(service, request.packages, request.options);

    expect(packageUpgradeReview.mock.calls[0]?.[0]).toMatchObject({
      minSeverity: undefined,
    });
  });
});

function statementReview(
  items: LeanChangelogStatement[],
  selection: UpgradeChangelogSelection = "focused",
): UpgradeReview {
  const review = formatterReview();
  review.changelog.statements = {
    selection,
    count: items.length,
    totalCount: items.length,
    matchingCount: items.length,
    items,
    coverage: [
      {
        version: "4.4.3",
        status: "classified",
        statementsTotal: items.length,
        statementsAssessed: items.length,
        statementsNotAssessed: 0,
        statementsNoImpact: 0,
        statementsUnclassified: 0,
      },
    ],
  };
  review.changelog.entries = [];
  review.changelog.sampledEntries = [];
  return review;
}
function unit(
  position = 0,
  tier = "must_act",
  ambiguous = false,
): LeanChangelogStatement {
  return {
    version: "4.4.3",
    position,
    sourceIndex: 0,
    sourcePosition: position,
    text: `* Evidence ${position}`,
    textTruncated: false,
    fullText: `Full evidence ${position}`,
    heading: "Changes",
    source: "releases",
    url: "https://example.com/notes",
    classification: {
      tier,
      ambiguous,
      kind: "changes_behavior_or_default",
      tierConfidence: 0.01,
      model: "jev",
      formulation: "v3",
    },
  };
}

describe("complete upgrade statement presentation", () => {
  it("shows generated-empty upgrade releases without implying no risk", () => {
    const review = statementReview([]);
    const coverage = review.changelog.statements!.coverage[0]!;
    coverage.status = "without_notes";
    coverage.generation = { status: "generated" };
    review.changelog.riskCoverage.versionsWithoutNotes = 1;
    const text = formatPackageUpgradeReviewTerminal(
      formatterResponse([review]),
    ).replace(/\s+/g, " ");
    expect(text).toContain(
      "No actionable statements (generated from commits).",
    );
    expect(text).toContain("not evidence of no risk");
    expect(text).not.toContain("Server empty notice");
  });
  it("hides generated release headings when every item is outside the preview", () => {
    const items = Array.from({ length: 7 }, (_, i) => ({
      ...unit(),
      version: `4.4.${i}`,
      source: "generated",
    }));
    const review = statementReview(items);
    const statements = review.changelog.statements!;
    statements.coverage = items.map(({ version }) => ({
      ...statements.coverage[0]!,
      version,
      statementsTotal: 1,
      statementsAssessed: 1,
      generation: { status: "generated" },
    }));
    const response = formatterResponse([review]);
    const preview = formatPackageUpgradeReviewTerminal(response);
    expect(preview).toContain("4.4.4");
    expect(preview).not.toContain("4.4.5");
    expect(preview).not.toContain("No statements match");
    expect(
      formatPackageUpgradeReviewTerminal(response, { verbose: true }),
    ).toContain("4.4.5");
  });
  it("keeps generated upgrade text compact, including when a filter hides statements", () => {
    const item = {
      ...unit(),
      source: "generated",
      url: undefined,
      heading: undefined,
      commits: ["https://example.com/commit/abcdef0"],
    };
    const review = statementReview([item]);
    review.changelog.statements!.coverage[0]!.generation = {
      status: "generated",
    };
    let text = formatPackageUpgradeReviewTerminal(
      formatterResponse([review]),
    ).replace(/\s+/g, " ");
    expect(text).toContain("(generated from commits)");
    expect(text).not.toContain("abcdef0");
    expect(text).not.toContain("Server notice");
    review.changelog.statements!.items = [];
    text = formatPackageUpgradeReviewTerminal(formatterResponse([review]));
    expect(text).toContain("No statements match this filter.");
    expect(text).not.toContain("(generated from commits)");
    expect(text).not.toContain("No actionable statements");
  });
  it("renders captured complete Express evidence with source order and whole-range counts", () => {
    const review = formatterReview({
      changelog: expressChangelog as UpgradeChangelog,
    });
    const text = formatPackageUpgradeReviewTerminal(
      formatterResponse([review]),
    );
    expect(text).toContain("0 require action (+8 uncertain)");
    expect(text).toContain("6 should know (+1 uncertain)");
    expect(text).toContain("15 matching statements of 141 parsed");
    expect(text.match(/^ {2}5\.2\.1/gm)).toHaveLength(1);
    expect(text).toContain("[!behavior] (uncertain)");
  });
  it("keeps one version and nearby sources in backend source order, without preview dumps", () => {
    const a = unit();
    const b = {
      ...unit(1, "should_know"),
      sourceIndex: 1,
      source: "changelog_file",
      url: "https://example.com/History.md",
      heading: "Security",
    };
    const review = statementReview([a, b]);
    review.changelog.entries = [
      { version: "4.4.3", bodyPreview: "DUPLICATE PREVIEW" },
    ];
    const text = formatPackageUpgradeReviewTerminal(
      formatterResponse([review]),
    );
    expect(text.match(/^ {2}4\.4\.3/gm)).toHaveLength(1);
    expect(text).toContain("\n  4.4.3\n    Release notes:");
    expect(text).not.toContain("DUPLICATE PREVIEW");
    expect(
      text.indexOf("Release notes: https://example.com/notes"),
    ).toBeLessThan(text.indexOf("Evidence 0"));
    expect(text.indexOf("Evidence 0")).toBeLessThan(
      text.indexOf("Changelog: https://example.com/History.md"),
    );
    expect(text).not.toContain("Sources\n");
    expect(text).not.toContain("Requires action (");
  });
  it("uses ambiguity alone, with optional kinds and no-impact plain bullets", () => {
    const a = unit();
    const b = unit(1, "should_know", true);
    b.classification!.tierConfidence = 0.99;
    const c = unit(2);
    delete c.classification!.kind;
    const d = unit(3, "should_know");
    delete d.classification!.kind;
    const n = unit(4, "no_impact");
    const u = unit(5);
    u.classification = null;
    const o = unit(6, "unclassified");
    const text = formatPackageUpgradeReviewTerminal(
      formatterResponse([statementReview([a, b, c, d, n, u, o], "all")]),
      { verbose: true },
    );
    expect(text).toContain("* [!behavior] Evidence 0");
    expect(text).toContain("* [behavior] (uncertain) Evidence 1");
    expect(text).toContain("* [!] Evidence 2");
    expect(text).toContain("* [should know] Evidence 3");
    expect(text).toContain("* Evidence 4");
    expect(text).toContain("* [unclassified] Evidence 5");
    expect(text).toContain("* [too long to classify - read it] Evidence 6");
    expect(text.match(/\(uncertain\)/g)).toHaveLength(1);
  });
  it("uses color as an aid while uncertain annotations stay muted", () => {
    const response = formatterResponse([
      statementReview([
        unit(),
        unit(1, "should_know"),
        unit(2, "must_act", true),
      ]),
    ]);
    const plain = formatPackageUpgradeReviewTerminal(response);
    const color = formatPackageUpgradeReviewTerminal(response, {
      useColors: true,
    });
    expect(stripAnsi(color)).toBe(plain);
    expect(color).toContain("\x1b[31m[!behavior]");
    expect(color).toContain("\x1b[33m[behavior]");
    expect(color).toContain("\x1b[2m[!behavior]");
  });
  it("keeps action quotes full, excerpts other tiers by Unicode characters and expands bounded text with verbose", () => {
    const action = unit();
    action.text = `* ${"🚀".repeat(260)}ACTION_END`;
    const note = unit(1, "should_know");
    note.text = `* ${"🚀".repeat(260)}NOTE_END`;
    const response = formatterResponse([statementReview([action, note])]);
    const compact = formatPackageUpgradeReviewTerminal(response);
    const verbose = formatPackageUpgradeReviewTerminal(response, {
      verbose: true,
    });
    expect(compact).toContain("ACTION_END");
    expect(compact).not.toContain("NOTE_END");
    expect(compact).toContain("Excerpt; use verbose");
    expect(compact).not.toContain("�");
    expect(verbose).toContain("NOTE_END");
    expect(verbose).not.toContain("Full evidence");
  });
  it("marks backend truncation separately and preserves predecessor context", () => {
    const item = unit();
    item.textTruncated = true;
    item.context = {
      heading: "Important",
      text: "* Parent context\n  * Nested detail",
      textTruncated: true,
      fullText: "UNSELECTED FULL CONTEXT",
    };
    const text = formatPackageUpgradeReviewTerminal(
      formatterResponse([statementReview([item])]),
    );
    expect(text).toContain("Parent context");
    expect(text).toContain("Nested detail");
    expect(text).toContain(
      "Statement truncated; use --verbose --json for full text",
    );
    expect(text).toContain("Context truncated");
    expect(text).not.toContain("UNSELECTED FULL CONTEXT");
  });
  it("labels the compact batch retry as a target-release action", () => {
    const row = statementReview([]);
    row.name = "@an-organization/a-package-with-a-long-descriptive-name";
    row.changelog.riskCoverage.versionsNotAssessed = 2;
    const batch = formatterResponse([row, formatterReview()]);
    const text = formatPackageUpgradeReviewTerminal(batch, {
      surface: "mcp",
    });
    expect(text.split("\n")).toContain(
      `    For the target release, retry later with pkg_changelog {"target":"npm:${row.name}@${row.targetVersion}"}`,
    );
  });
  it.each(["focused", "actionable", "important", "all"] as const)(
    "always discloses effective selection %s even with no items",
    (selection) => {
      const review = statementReview([], selection);
      review.changelog.riskCoverage.versionsNotAssessed = 4;
      review.changelog.riskCoverage.unitsNoImpact = 20;
      review.changelog.riskCoverage.itemsUnclassified = 2;
      review.changelog.statements!.coverage[0]!.status = "not_assessed";
      review.changelog.statements!.coverage[0]!.statementsNotAssessed = 6;
      const text = formatPackageUpgradeReviewTerminal(
        formatterResponse([review]),
      );
      expect(text).toContain(`Selection: ${selection}`);
      expect(text).toContain("4 not assessed");
      expect(text.includes("Filter excludes")).toBe(selection !== "all");
      expect(text).not.toMatch(/\bsafe\b/i);
    },
  );
  it("shows zero-note and unparseable versions without treating them as no impact", () => {
    const review = statementReview([]);
    const cov = review.changelog.statements!.coverage[0]!;
    cov.status = "without_notes";
    review.changelog.riskCoverage.versionsWithoutNotes = 1;
    const text = formatPackageUpgradeReviewTerminal(
      formatterResponse([review]),
    );
    expect(text).toContain(
      "Upstream release notes aren't available to this request",
    );
    expect(text).toContain("not evidence of no risk");
    cov.status = "unparseable";
    expect(
      formatPackageUpgradeReviewTerminal(formatterResponse([review])),
    ).toContain("Upstream notes contain no parsed statements");
  });
  it("sanitizes release text, metadata, context and URLs while JSON remains faithful", () => {
    const item = unit();
    item.text = "* raw\x1b[31m quote";
    item.url = "https://example.com/notes\x1b[31m";
    item.heading = "heading\x1b[31m";
    item.context = { text: "context\x1b[31m", textTruncated: false };
    const review = statementReview([item]);
    review.changelog.entries = [
      {
        version: "4.4.4",
        htmlUrl: "https://example.com/entry\x1b]8;;evil\x07",
      },
    ];
    review.changelog.statements!.coverage.push({
      ...review.changelog.statements!.coverage[0]!,
      version: "4.4.4",
      status: "without_notes",
      statementsTotal: 0,
    });
    const response = formatterResponse([review]);
    const text = formatPackageUpgradeReviewTerminal(response);
    expect(text).toContain("https://example.com/entry");
    expect(text).not.toContain("\x07");
    expect(text).not.toContain("\x1b");
    expect(JSON.stringify(response)).toContain("\\u001b");
  });
  it("bounds the preview, reserves space for actions and keeps full JSON and verbose evidence", () => {
    const row = statementReview(
      Array.from({ length: 7 }, (_, i) =>
        unit(i, i === 6 ? "must_act" : "should_know"),
      ),
    );
    const response = formatterResponse([row]);
    for (const surface of ["cli", "mcp"] as const) {
      const text = formatPackageUpgradeReviewTerminal(response, {
        surface,
        terminalWidth: 40,
      }).replace(/\s+/g, " ");
      expect(text).toContain("Showing 5 of 7 changes");
      expect(text).toContain(surface === "cli" ? "--verbose" : "verbose=true");
      expect(text).toContain("Evidence 6");
      expect(text).not.toContain("Evidence 5");
      expect(text.match(/Evidence [0-6]/g)).toHaveLength(5);
    }
    expect(
      formatPackageUpgradeReviewTerminal(response, { verbose: true }),
    ).toContain("Evidence 5");
    expect(row.changelog.statements!.items).toHaveLength(7);
  });
  it("uses whole-range counters for batch ranking and never mutates JSON order", () => {
    const first = statementReview([unit()]);
    first.name = "first";
    first.changelog.riskCoverage.itemsMustActConfident = 1;
    first.changelog.riskCoverage.itemsMustActAmbiguous = 20;
    const second = statementReview([], "actionable");
    second.name = "second";
    second.changelog.riskCoverage.itemsMustActConfident = 13;
    second.changelog.riskCoverage.itemsMustActAmbiguous = 28;
    const response = formatterResponse([first, second]);
    response.filter = { changes: "actionable" };
    const text = formatPackageUpgradeReviewTerminal(response);
    expect(text.indexOf("npm:second")).toBeLessThan(text.indexOf("npm:first"));
    expect(text).toContain("13 act (+28 uncertain)");
    expect(text).toContain("applies to detailed reports");
    expect(text).not.toContain("Evidence 0");
    expect(response.reviews[0]!.name).toBe("first");
    expect(
      formatPackageUpgradeReviewTerminal(response, { verbose: true }),
    ).toContain("Evidence 0");
  });
  it("retains complete normalized JSON evidence and explicit-only filter echo", async () => {
    const backend = structuredClone(backendResponse);
    backend.reviews[0]!.changelog.statements = {
      totalCount: 2,
      matchingCount: 2,
      items: [
        {
          ...unit(),
          commits: undefined,
          classification: {
            tier: "MUST_ACT",
            ambiguous: false,
            kind: "CHANGES_BEHAVIOR_OR_DEFAULT",
            tierConfidence: 0.01,
            model: "old",
            formulation: "v2",
          },
        },
        { ...unit(1), commits: undefined, classification: null },
      ],
      coverage: [],
    };
    const service = createMockPackageIntelligenceService({
      packageUpgradeReview: mock(async () => backend),
    });
    const request = buildPackageUpgradeReviewRequest({
      registry: "npm",
      packageName: "zod",
      currentVersion: "4.3.6",
      targetVersion: "4.4.3",
      changes: "all",
    });
    const result = await buildPackageUpgradeReview(service, request.packages, {
      ...request.options,
      changelogView: "json",
    });
    expect(result.filter).toEqual({ changes: "all" });
    expect(result.reviews[0]!.changelog.statements).toMatchObject({
      selection: "all",
      count: 2,
      items: [
        {
          source: "releases",
          classification: {
            tier: "must_act",
            tierConfidence: 0.01,
            model: "old",
            formulation: "v2",
          },
        },
        { classification: null },
      ],
    });
    expect(JSON.stringify(result)).not.toContain('"riskItems"');
    expect(JSON.stringify(result)).not.toContain('"itemsOmitted"');
    delete request.options.explicitChanges;
    expect(
      (
        await buildPackageUpgradeReview(
          service,
          request.packages,
          request.options,
        )
      ).filter,
    ).toBeUndefined();
  });
});

describe("upgrade unknown vulnerability evidence", () => {
  it("preserves generic unknown details and direct assessment evidence in JSON and text", async () => {
    const backend = structuredClone(backendResponse);
    const row = backend.reviews[0]!;
    const message = "Unavailable version. Did you mean 4.4.3?";
    row.unknownDetails = [
      { section: "SECURITY", code: "future_code", message, retryable: false },
    ];
    row.unknowns = [message];
    Object.assign(row.security.target!, {
      assessmentStatus: "FUTURE_STATUS",
      unknownVulnerabilityCount: 3,
      allCount: 4,
    });
    Object.assign(row.security.added[0]!, {
      assessmentStatus: "UNKNOWN",
      assessmentReasons: ["MISSING_RANGES", "FUTURE_REASON"],
    });
    const request = buildPackageUpgradeReviewRequest({
      registry: "npm",
      packageName: "zod",
      currentVersion: "4.3.6",
      targetVersion: "4.4.3",
    });
    const result = await buildPackageUpgradeReview(
      createMockPackageIntelligenceService({
        packageUpgradeReview: mock(async () => backend),
      }),
      request.packages,
      request.options,
    );
    const json = JSON.parse(JSON.stringify(result));
    expect(json.reviews[0].unknownDetails).toEqual(row.unknownDetails);
    expect(json.reviews[0].unknowns).toEqual([message]);
    expect(json.reviews[0].security.target).toMatchObject({
      assessmentStatus: "FUTURE_STATUS",
      unknownVulnerabilityCount: 3,
    });
    expect(json.reviews[0].security.added[0].assessmentReasons).toEqual([
      "MISSING_RANGES",
      "FUTURE_REASON",
    ]);
    for (const surface of ["cli", "mcp"] as const) {
      const text = formatPackageUpgradeReviewTerminal(result, {
        surface,
        terminalWidth: 200,
      });
      expect(text).toContain("FUTURE_STATUS");
      expect(text).toContain("Target: 3 of 4 advisories not evaluable");
      expect(text).toContain(
        surface === "mcp" ? 'advisory_scope="unknown"' : "--scope unknown",
      );
      expect(text).toContain("Advisory has no affected ranges");
      expect(text).not.toContain("FUTURE_REASON");
      expect(text).not.toContain("future_code");
      expect(text.split(message)).toHaveLength(2);
    }
  });
  it("shows unknown advisory counts in compact batch triage", () => {
    const row = formatterReview();
    row.security.target!.unknownVulnerabilityCount = 2;
    row.security.target!.assessmentStatus = "FUTURE_STATUS";
    const text = formatPackageUpgradeReviewTerminal(
      formatterResponse([row, { ...row, name: "second" }]),
    );
    expect(text).toContain("? -> 2 unknown advisories");
    expect(text).toContain("FUTURE_STATUS");
  });
});

describe("reviewed upgrade uncertainty", () => {
  it("omits implied assessment lines and uses fully addressed native hints", () => {
    const row = formatterReview();
    Object.assign(row.security.current!, {
      assessmentStatus: "NON_AFFECTING",
      affectedCount: 0,
      unknownVulnerabilityCount: 0,
    });
    Object.assign(row.security.target!, {
      assessmentStatus: "AFFECTED",
      affectedCount: 1,
      unknownVulnerabilityCount: 0,
    });
    let text = formatPackageUpgradeReviewTerminal(formatterResponse([row]));
    expect(text).not.toContain("Current: Assessment");
    expect(text).not.toContain("Target: Assessment");
    expect(text).not.toContain("advisories not evaluable");
    Object.assign(row.security.target!, {
      unknownVulnerabilityCount: 3,
      allCount: 31,
    });
    for (const surface of ["cli", "mcp"] as const) {
      text = formatPackageUpgradeReviewTerminal(formatterResponse([row]), {
        surface,
        terminalWidth: 200,
      });
      expect(text).toContain("Target: 3 of 31 advisories not evaluable");
      expect(text).toContain(
        surface === "mcp"
          ? 'pkg_vulns target="npm:zod@4.4.3" advisory_scope="unknown"'
          : "pkg vulns npm:zod@4.4.3 --scope unknown",
      );
      expect(text).not.toContain("Assessment AFFECTED");
    }
  });
  it("does not repeat generic detail messages in verbose batch triage", () => {
    const row = formatterReview();
    const message = "Unique incomplete evidence message";
    row.unknownDetails = [{ section: "SECURITY", code: "future", message }];
    row.unknowns = [message];
    const response = formatterResponse([
      row,
      { ...formatterReview(), name: "second" },
    ]);
    const compact = formatPackageUpgradeReviewTerminal(response);
    expect(compact.split(message)).toHaveLength(2);
    const verbose = formatPackageUpgradeReviewTerminal(response, {
      verbose: true,
    });
    expect(verbose.split(message)).toHaveLength(2);
    expect(verbose).not.toContain("    Unknown:");
  });
});

describe("round 2 upgrade evidence", () => {
  it("compacts affected advisory JSON on both comparison sides and diff lists", async () => {
    const backend = structuredClone(backendResponse);
    const row = backend.reviews[0]!;
    const advisory = {
      ...row.security.added[0]!,
      assessmentStatus: "AFFECTED",
      assessmentReasons: [],
    };
    row.security.current!.advisories = [advisory];
    row.security.target!.advisories = [advisory];
    for (const key of [
      "added",
      "removed",
      "notAddressed",
      "fixed",
      "introduced",
      "unchanged",
    ] as const)
      row.security[key] = [advisory];
    // The normalizer passes the service-owned compatibility field through.
    row.unknowns = ["owned by core"];
    const request = buildPackageUpgradeReviewRequest({
      registry: "npm",
      packageName: "zod",
      currentVersion: "4.3.6",
      targetVersion: "4.4.3",
    });
    const result = await buildPackageUpgradeReview(
      createMockPackageIntelligenceService({
        packageUpgradeReview: mock(async () => backend),
      }),
      request.packages,
      request.options,
    );
    const security = result.reviews[0]!.security;
    const { assessmentStatus, assessmentReasons, ...expected } = {
      ...advisory,
      severityLabel: "high",
    };
    const lean = JSON.stringify(expected);
    for (const actual of [
      security.current!.advisories![0],
      security.target!.advisories![0],
      ...[
        "added",
        "removed",
        "notAddressed",
        "fixed",
        "introduced",
        "unchanged",
      ].map((key) => security[key as "added"][0]),
    ]) {
      expect(JSON.stringify(actual)).toBe(lean);
      expect(JSON.stringify(advisory).length - lean.length).toBe(
        ',"assessmentStatus":"AFFECTED","assessmentReasons":[]'.length,
      );
    }
    expect(result.reviews[0]!.unknowns).toEqual(["owned by core"]);
  });
  it("omits producer NOT_ASSESSED prose on rows without a verified fix while retaining JSON evidence", async () => {
    const backend = structuredClone(backendResponse);
    backend.reviews[0]!.security.notAddressed = [
      {
        ...backend.reviews[0]!.security.added[0]!,
        assessmentStatus: "NOT_ASSESSED",
        assessmentReasons: [],
      },
    ];
    const request = buildPackageUpgradeReviewRequest({
      registry: "npm",
      packageName: "zod",
      currentVersion: "4.3.6",
      targetVersion: "4.4.3",
    });
    const result = await buildPackageUpgradeReview(
      createMockPackageIntelligenceService({
        packageUpgradeReview: mock(async () => backend),
      }),
      request.packages,
      request.options,
    );
    const text = formatPackageUpgradeReviewTerminal(result);
    expect(text).toContain("Current direct advisories without a verified fix");
    expect(text).toContain("GHSA-new");
    expect(text).not.toContain("no concrete version assessed");
    expect(result.reviews[0]!.security.notAddressed[0]!.assessmentStatus).toBe(
      "NOT_ASSESSED",
    );
    expect(JSON.stringify(result)).not.toContain('"assessmentReasons":[]');
  });
  it("uses singular advisory for a corpus of one", () => {
    const row = formatterReview();
    Object.assign(row.security.target!, {
      unknownVulnerabilityCount: 1,
      allCount: 1,
    });
    expect(
      formatPackageUpgradeReviewTerminal(formatterResponse([row])),
    ).toContain("1 of 1 advisory not evaluable");
  });
});

describe("selected release support in upgrade reviews", () => {
  function side(ended: boolean) {
    return {
      findings: [],
      retainedWarnings: [],
      upstreamSupport: {
        product: "Django",
        line: ended ? "4.2" : "5.2",
        status: ended ? "END_OF_LIFE" : "SUPPORTED",
        endsOn: ended ? "2026-04-07" : "2028-04-30",
        stale: false,
        securityEvidence: [
          { source: "https://endoflife.date/django", observedAt: "2026-06-01" },
        ],
      },
    };
  }
  it.each([
    [true, false],
    [false, true],
    [true, true],
    [false, false],
  ] as const)(
    "distinguishes current ended=%s and target ended=%s",
    (current, target) => {
      const row = formatterReview({
        lifecycle: { current: side(current), target: side(target) },
      });
      for (const rows of [[row], [row, formatterReview({ name: "other" })]]) {
        for (const verbose of [false, true]) {
          const text = formatPackageUpgradeReviewTerminal(
            formatterResponse(rows),
            { terminalWidth: 40, verbose },
          ).replace(/\s+/g, " ");
          expect(text.match(/WARNING:/g)?.length ?? 0).toBe(
            current || target ? 1 : 0,
          );
          if (!verbose && !current && !target) {
            expect(text).not.toContain("Django");
            continue;
          }
          expect(text).toContain(
            current
              ? "Current: Django 4.2 ended 2026-04-07"
              : "Current: Django 5.2 supported until 2028-04-30",
          );
          expect(text).toContain(
            target
              ? "Target: Django 4.2 ended 2026-04-07"
              : "Target: Django 5.2 supported until 2028-04-30",
          );
          expect(text).toContain("endoflife.date");
        }
      }
    },
  );
  it.each([
    [true, false],
    [false, true],
    [true, true],
    [false, false],
  ] as const)(
    "compares undated support (current ended=%s, target ended=%s)",
    (a, b) => {
      function undated(ended: boolean) {
        const { upstreamSupport: s, ...rest } = side(ended);
        return {
          ...rest,
          upstreamSupport: {
            ...s,
            product: "Express",
            line: ended ? "3" : "4",
            endsOn: null,
            securityEvidence: [],
            statusEvidence: [
              { source: "https://expressjs.com", observedAt: "2026-12-16" },
            ],
          },
        };
      }
      const row = formatterReview({
        lifecycle: { current: undated(a), target: undated(b) },
      });
      const text = formatPackageUpgradeReviewTerminal(
        formatterResponse([row]),
        { terminalWidth: 40 },
      ).replace(/\s+/g, " ");
      expect(text.match(/WARNING:/g)?.length ?? 0).toBe(a || b ? 1 : 0);
      if (!a && !b) return expect(text).not.toContain("expressjs.com");
      expect(text).toContain(
        a ? "Current: Express 3 ended" : "Current: Express 4 supported",
      );
      expect(text).toContain(
        b ? "Target: Express 3 ended" : "Target: Express 4 supported",
      );
      expect(text).toContain(
        a && b
          ? "either release"
          : a
            ? "the current release"
            : "the target release",
      );
      expect(text.match(/expressjs.com/g)).toHaveLength(1);
      expect(text).not.toContain("date unknown");
      expect(text).not.toContain("observed 2026-12-16");
    },
  );
  it("does not turn a stale or missing schedule into a confirmed end", () => {
    const current = side(true);
    current.upstreamSupport.stale = true;
    const text = formatPackageUpgradeReviewTerminal(
      formatterResponse([formatterReview({ lifecycle: { current } })]),
    ).replace(/\s+/g, " ");
    expect(text).toContain("unconfirmed");
    expect(text).toContain("Target: unconfirmed");
    expect(text).not.toContain("fixes may no longer arrive");
  });
});

it("groups matching native notices and suppresses duplicate legacy deprecation", () => {
  const notice = {
    findings: [{ kind: "DEPRECATED", scope: "RELEASE", reason: "bad release" }],
    retainedWarnings: [],
  };
  const row = formatterReview({
    lifecycle: { current: notice, target: notice },
  });
  for (const verbose of [false, true]) {
    const text = formatPackageUpgradeReviewTerminal(formatterResponse([row]), {
      verbose,
    });
    expect(text).toContain("Registry notice for both releases");
    expect(text.match(/bad release/g)).toHaveLength(1);
    expect(text).not.toContain("Target: deprecated");
  }
});

it.each(["YANKED", "UNLISTED", "LEGACY_UNCLASSIFIED"])(
  "prefers %s to coarse compatibility fields in both review views",
  (kind) => {
    const notice =
      kind === "LEGACY_UNCLASSIFIED"
        ? {
            retainedWarnings: [
              { classification: kind, reason: "legacy warning" },
            ],
          }
        : { findings: [{ kind }] };
    const row = formatterReview({
      lifecycle: { current: notice, target: notice },
    });
    const other = formatterReview({ name: "other" });
    other.security.target = { ...other.security.target!, deprecated: false };
    for (const rows of [[row], [row, other]]) {
      const text = formatPackageUpgradeReviewTerminal(formatterResponse(rows));
      expect(text).toContain("Registry notice for both releases");
      expect(text).not.toContain("bad release");
      expect(text).not.toContain("Target: deprecated");
      expect(text).not.toContain("| deprecated |");
      expect(text).toContain(
        kind === "YANKED"
          ? "Yanked"
          : kind === "UNLISTED"
            ? "Unlisted"
            : "legacy warning",
      );
    }
  },
);

it("projects both selected schedules without empty native fields and preserves uncertainty", async () => {
  const backend = structuredClone(backendResponse);
  const native = {
    findings: [],
    retainedWarnings: [],
    contentSafety: { filtered: false },
  };
  const support = {
    product: "Demo",
    line: "1",
    status: "CONFLICTING",
    stale: false,
    endsOn: null,
    securityEvidence: [],
    gaps: [],
  };
  backend.reviews[0]!.lifecycle = {
    current: { ...native, upstreamSupport: support },
    target: { ...native, upstreamSupport: null },
  };
  const service = createMockPackageIntelligenceService({
    packageUpgradeReview: async () => backend,
  });
  const request = buildPackageUpgradeReviewRequest({
    registry: "npm",
    packageName: "demo",
    currentVersion: "1.0",
    targetVersion: "2.0",
    format: "json",
  });
  const result = await buildPackageUpgradeReview(
    service,
    request.packages,
    request.options,
  );
  expect(JSON.parse(JSON.stringify(result)).reviews[0].lifecycle).toEqual({
    current: { upstreamSupport: support },
  });
  const text = formatPackageUpgradeReviewTerminal(result);
  expect(text).toContain("disputed");
  expect(text).toContain("Target: unconfirmed");
  expect(text).not.toContain("fixes may no longer arrive");
});

it("separates support and publisher evidence with readable labels without color", () => {
  const row = formatterReview({
    lifecycle: {
      current: {
        upstreamSupport: {
          product: "Demo",
          line: "1",
          endsOn: "2026-01-01",
          stale: false,
          status: "END_OF_LIFE",
          securityEvidence: [],
        },
        retainedWarnings: [{ classification: "LEGACY_UNCLASSIFIED" }],
      },
      target: { findings: [{ kind: "YANKED" }] },
    },
  });
  const response = formatterResponse([row]);
  const text = formatPackageUpgradeReviewTerminal(response, {
    verbose: true,
    terminalWidth: 40,
  });
  expect(text).toContain("Upstream security support\n  Current:");
  expect(text).toContain("\n  WARNING:");
  expect(text).toContain(
    "\n\nCurrent registry notice\n  Publisher warning (unclassified).\n\nTarget registry notice\n  Yanked",
  );
  expect(text).not.toContain("undefined");
  const styled = formatPackageUpgradeReviewTerminal(response, {
    verbose: true,
    terminalWidth: 40,
    useColors: true,
  });
  expect(stripAnsi(styled)).toBe(text);
  const warning = styled
    .split("\n")
    .filter(
      (line) =>
        stripAnsi(line).includes("WARNING:") ||
        stripAnsi(line).includes("no longer arrive"),
    );
  expect(warning).toHaveLength(2);
  for (const line of warning) expect(line.startsWith("\x1b[33m")).toBe(true);
});

it("explains an unavailable mapped schedule without inventing deprecation or EOL", () => {
  const schedule = (line: string) => ({
    upstreamSupport: {
      product: "Django",
      line,
      status: "UNKNOWN",
      stale: false,
      endsOn: null,
      securityEvidence: [],
      gaps: [
        {
          source: "https://endoflife.date/api/v1/products/django",
          reason: "SCHEDULE_UNAVAILABLE",
        },
      ],
    },
  });
  const row = formatterReview({
    lifecycle: { current: schedule("4.2"), target: schedule("5.2") },
  });
  row.security.target = { ...row.security.target!, deprecated: undefined };
  for (const rows of [[row], [row, formatterReview({ name: "other" })]]) {
    const text = formatPackageUpgradeReviewTerminal(formatterResponse(rows), {
      terminalWidth: 40,
    }).replace(/\s+/g, " ");
    expect(text).toContain("Upstream security support");
    expect(text).toContain("Current: Django 4.2 schedule unavailable");
    expect(text).toContain("Target: Django 5.2 schedule unavailable");
    expect(text.match(/Source: endoflife.date/g)).toHaveLength(1);
    expect(text).not.toContain("deprecation unknown");
    expect(text).not.toContain("fixes may no longer arrive");
  }
});

it("explains reviewed fixes on affected upgrade advisories", () => {
  const row = structuredClone(formatterReview());
  row.security.removed = [{ id: "FIXED-1", fixedIn: ["4.4.0"] }];
  row.security.current!.advisories = [
    { id: "FIXED-1", assessmentReasons: ["REVIEWED_FIX_DISAGREEMENT"] },
  ];
  row.security.target!.advisories = [structuredClone(row.security.added[0]!)];
  row.security.target!.advisories[0]!.assessmentReasons = [
    "REVIEWED_FIX_DISAGREEMENT",
    "FUTURE_REASON",
  ];
  for (const surface of ["cli", "mcp"] as const)
    for (const terminalWidth of [40, 80]) {
      const text = formatPackageUpgradeReviewTerminal(
        formatterResponse([row]),
        { surface, terminalWidth },
      ).replace(/\s+/g, " ");
      expect(
        text.split(
          "GitHub's reviewed advisory lists this version as fixed, but the project's own advisory still lists it as affected.",
        ),
      ).toHaveLength(3);
      expect(text).toContain("FIXED-1: 4.3.6: GitHub's reviewed advisory");
      expect(text).toContain("4.4.3: GitHub's reviewed advisory");
      expect(text).not.toContain("FUTURE_REASON");
    }
});

it("uses target advisory reasons only for compact upgrade text", async () => {
  const backend = structuredClone(backendResponse);
  const row = backend.reviews[0]!;
  row.security.target!.advisories = [
    {
      ...row.security.added[0]!,
      assessmentReasons: ["REVIEWED_FIX_DISAGREEMENT"],
    },
  ];
  const request = buildPackageUpgradeReviewRequest({
    registry: "npm",
    packageName: "zod",
    currentVersion: "4.3.6",
    targetVersion: "4.4.3",
  });
  const service = createMockPackageIntelligenceService({
    packageUpgradeReview: mock(async () => backend),
  });
  for (const surface of ["cli", "mcp"] as const)
    for (const terminalWidth of [40, 80]) {
      const text = await renderUpgradeReview(service, request, {
        surface,
        terminalWidth,
        json: false,
      });
      expect(
        text
          .replace(/\s+/g, " ")
          .split(
            "GitHub's reviewed advisory lists this version as fixed, but the project's own advisory still lists it as affected.",
          ),
      ).toHaveLength(2);
    }
  const json = await renderUpgradeReview(service, request, { json: true });
  expect(json).not.toMatch(
    /REVIEWED_FIX_DISAGREEMENT|GitHub's reviewed advisory/,
  );
});

it("distinguishes known target findings from fixes that could not be checked", async () => {
  const backend = structuredClone(backendResponse);
  const component = {
    component: "libxml2",
    currentVersions: ["2.12.9"],
    targetVersions: ["2.14.6"],
    fixedCount: 2,
    notAddressedCount: 1,
    introducedCount: 1,
    targetAffectedCount: 12,
  };
  const rows = [
    component,
    { ...component, component: "Mixed", targetAffectedCount: 1 },
    {
      ...component,
      component: "TLS",
      targetVersions: null,
      targetAffectedCount: null,
      notAddressedCount: 11,
      introducedCount: 0,
    },
    {
      ...component,
      component: "Other",
      targetVersions: [],
      fixedCount: 0,
      introducedCount: 0,
      targetAffectedCount: 0,
    },
  ];
  backend.reviews[0]!.security.bundledComponents = rows;
  const service = createMockPackageIntelligenceService({
    packageUpgradeReview: async () => backend,
  });
  for (const verbose of [false, true]) {
    const request = buildPackageUpgradeReviewRequest({
      registry: "npm",
      packageName: "zod",
      currentVersion: "4.3.6",
      targetVersion: "4.4.3",
      verbose,
    });
    const text = await renderUpgradeReview(service, request, {
      json: false,
      terminalWidth: 100,
    });
    expect(text).toContain(
      "Bundled: libxml2 2.12.9 -> 2.14.6: 12 affected | 2 fixed | 1 added | 1 not confirmed fixed",
    );
    expect(text).toContain(
      "Bundled: TLS 2.12.9 -> unknown: affected count unknown | 2 fixed | 11 not confirmed fixed",
    );
    expect(text).toContain(
      "Mixed 2.12.9 -> 2.14.6: 1 affected | 2 fixed | 1 added | 1 not confirmed fixed",
    );
    expect(text).toContain(
      "Other 2.12.9 -> none found: 0 affected | 1 not confirmed fixed",
    );
    expect(text).not.toContain("0 introduced");
    const result = JSON.parse(
      await renderUpgradeReview(service, request, { json: true }),
    );
    expect(result.reviews[0].security.bundledComponents).toEqual(rows);
  }
});

it("shows a bundled component and a reviewed fix disagreement once each in the same review", async () => {
  const backend = structuredClone(backendResponse);
  const security = backend.reviews[0]!.security;
  security.bundledComponents = [
    {
      component: "libxml2",
      currentVersions: ["2.12.9"],
      targetVersions: ["2.14.6"],
      fixedCount: 0,
      notAddressedCount: 0,
      introducedCount: 1,
      targetAffectedCount: 1,
    },
  ];
  security.target!.advisories = [
    {
      ...security.added[0]!,
      assessmentReasons: ["REVIEWED_FIX_DISAGREEMENT"],
    },
  ];
  const service = createMockPackageIntelligenceService({
    packageUpgradeReview: async () => backend,
  });
  for (const verbose of [false, true]) {
    const request = buildPackageUpgradeReviewRequest({
      registry: "npm",
      packageName: "zod",
      currentVersion: "4.3.6",
      targetVersion: "4.4.3",
      verbose,
    });
    for (const surface of ["cli", "mcp"] as const)
      for (const terminalWidth of [40, 80]) {
        const text = (
          await renderUpgradeReview(service, request, {
            json: false,
            surface,
            terminalWidth,
          })
        ).replace(/\s+/g, " ");
        expect(
          text.split("Bundled: libxml2 2.12.9 -> 2.14.6: 1 affected | 1 added"),
        ).toHaveLength(2);
        expect(
          text.split(
            "GitHub's reviewed advisory lists this version as fixed, but the project's own advisory still lists it as affected.",
          ),
        ).toHaveLength(2);
      }
  }
});

it("tells the reader once to check conflicting sources for a target advisory", async () => {
  const conflict =
    "Independent sources disagree about whether this release is affected. Check the sources before choosing a fix";
  const reviewed =
    "GitHub's reviewed advisory lists this version as fixed, but the project's own advisory still lists it as affected.";
  // [diff row reasons, target row reasons]: the target alone, both rows, and
  // a diff row naming only the other disagreement.
  const cases: [string[], string[]][] = [
    [[], ["SOURCE_CONFLICT"]],
    [["SOURCE_CONFLICT"], ["SOURCE_CONFLICT"]],
    [
      ["REVIEWED_FIX_DISAGREEMENT"],
      ["REVIEWED_FIX_DISAGREEMENT", "SOURCE_CONFLICT"],
    ],
  ];
  for (const [diffReasons, targetReasons] of cases) {
    const backend = structuredClone(backendResponse);
    const security = backend.reviews[0]!.security;
    security.added[0]!.assessmentReasons = diffReasons;
    security.target!.advisories = [
      { ...security.added[0]!, assessmentReasons: targetReasons },
    ];
    const service = createMockPackageIntelligenceService({
      packageUpgradeReview: async () => backend,
    });
    for (const verbose of [false, true]) {
      const request = buildPackageUpgradeReviewRequest({
        registry: "npm",
        packageName: "zod",
        currentVersion: "4.3.6",
        targetVersion: "4.4.3",
        verbose,
      });
      for (const surface of ["cli", "mcp"] as const)
        for (const terminalWidth of [40, 80]) {
          const text = (
            await renderUpgradeReview(service, request, {
              json: false,
              surface,
              terminalWidth,
            })
          ).replace(/\s+/g, " ");
          expect(text.split(conflict)).toHaveLength(2);
          expect(text.split(reviewed)).toHaveLength(
            targetReasons.includes("REVIEWED_FIX_DISAGREEMENT") ? 2 : 1,
          );
        }
    }
  }
});

it("explains a reason that only the release's own assessment carries", async () => {
  for (const [reason, text] of [
    [
      "PACKAGE_REVIEW_UNPROVED",
      "The reviewed advisory could not be verified against the maintainer's repository and revision",
    ],
    [
      "PACKAGE_PATCH_SPELLING_UNPROVED",
      "The advisory's prerelease fix version could not be matched to a published version, so it is not recommended yet",
    ],
  ] as const) {
    const backend = structuredClone(backendResponse);
    const security = backend.reviews[0]!.security;
    security.added[0]!.assessmentReasons = [];
    security.target!.advisories = [
      { ...security.added[0]!, assessmentReasons: [reason, reason] },
    ];
    const service = createMockPackageIntelligenceService({
      packageUpgradeReview: async () => backend,
    });
    const request = buildPackageUpgradeReviewRequest({
      registry: "npm",
      packageName: "zod",
      currentVersion: "4.3.6",
      targetVersion: "4.4.3",
      verbose: true,
    });
    for (const surface of ["cli", "mcp"] as const) {
      const output = (
        await renderUpgradeReview(service, request, {
          json: false,
          surface,
          terminalWidth: 80,
        })
      ).replace(/\s+/g, " ");
      expect(output.split(text)).toHaveLength(2);
    }
  }
});

it("distinguishes hidden upgrade findings from a clean version or dependency tree", async () => {
  const backend = structuredClone(backendResponse);
  backend.reviews[0]!.unknownDetails = [
    {
      section: "TRANSITIVE_SECURITY",
      code: "transitive_dependencies_unresolved",
      message: "Dependency graph incomplete.",
    },
  ];
  const security = backend.reviews[0]!.security;
  security.added = [];
  security.current!.assessmentStatus = "AFFECTED";
  Object.assign(security.target!, {
    affectedCount: 0,
    allCount: 1,
    nonAffectingCount: 1,
    assessmentStatus: "NON_AFFECTING",
  });
  Object.assign(security.transitive!, {
    targetAffected: 0,
    introducedPackages: [],
    introducedPackageDetails: { entries: [], totalCount: 0, truncated: false },
  });
  const service = createMockPackageIntelligenceService({
    packageUpgradeReview: async () => backend,
  });
  for (const verbose of [false, true]) {
    const request = buildPackageUpgradeReviewRequest({
      registry: "npm",
      packageName: "zod",
      currentVersion: "4.3.6",
      targetVersion: "4.4.3",
      minSeverity: "critical",
      verbose,
    });
    const data = JSON.parse(
      await renderUpgradeReview(service, request, { json: true }),
    );
    expect(data[verbose ? "filter" : "checks"].minSeverity).toBe("critical");
    expect(data.reviews[0].security.current.assessmentStatus).toBe("AFFECTED");
    expect(data.reviews[0].security.target).not.toHaveProperty(
      "assessmentStatus",
    );
    for (const surface of ["cli", "mcp"] as const)
      for (const terminalWidth of [40, 80]) {
        const text = (
          await renderUpgradeReview(service, request, {
            surface,
            terminalWidth,
            json: false,
          })
        ).replace(/\s+/g, " ");
        expect(text).toContain(
          "Current: This version is affected, but no finding matches the severity filter.",
        );
        expect(text).toContain(
          "Target: No affected finding matches the severity filter.",
        );
        expect(text).toContain(
          "Dependency check incomplete. No confirmed dependency finding matches the severity filter.",
        );
        expect(text).toContain(
          `Lower ${surface === "cli" ? "--min-severity" : "min_severity"} to see lower ratings, or omit it to include unrated findings.`,
        );
        expect(text).not.toMatch(
          /0 affected|0 confirmed affected|current: AFFECTED|0 still affected/i,
        );
      }
  }
});

it("ranks a publisher label without inventing a numeric score", async () => {
  const backend = structuredClone(backendResponse);
  const target = backend.reviews[0]!.security.target!;
  target.affectedCount = target.allCount = 3;
  target.advisories = [
    { id: "MEDIUM", severity: 6.9 },
    { id: "LOW", severity: 2.5 },
    { id: "HIGH", severityLabel: "HIGH" },
  ].map((row) => ({ ...row, aliases: [], fixedIn: [] }));
  const service = createMockPackageIntelligenceService({
    packageUpgradeReview: async () => backend,
  });
  const request = buildPackageUpgradeReviewRequest({
    registry: "npm",
    packageName: "zod",
    currentVersion: "4.3.6",
    targetVersion: "4.4.3",
  });
  const data = JSON.parse(
    await renderUpgradeReview(service, request, { json: true }),
  );
  expect(data.reviews[0].security.targetExamples[0]).toMatchObject({
    id: "HIGH",
    severityLabel: "high",
  });
  expect(data.reviews[0].security.targetExamples[0]).not.toHaveProperty(
    "severity",
  );
  const text = await renderUpgradeReview(service, request, { json: false });
  expect(text.indexOf("HIGH high")).toBeGreaterThan(-1);
  expect(text.indexOf("HIGH high")).toBeLessThan(text.indexOf("MEDIUM"));
});

it("labels batch triage deltas as severity matches", () => {
  const response = formatterResponse([
    formatterReview(),
    formatterReview({ name: "other" }),
  ]);
  response.filter = { minSeverity: "critical" };
  const text = formatPackageUpgradeReviewTerminal(response, { verbose: true });
  expect(text).toContain("direct matches:");
  expect(text).toContain("transitive matches:");
});

describe("resolved releases and unreviewed entries", () => {
  type WireRow = PackageUpgradeReviewResponse["reviews"][number];
  const row = (overrides: Partial<WireRow> = {}): WireRow => ({
    ...backendResponse.reviews[0]!,
    unknowns: [],
    unknownDetails: undefined,
    ...overrides,
  });
  const noCoverage = {
    versionsClassified: 0,
    versionsNotAssessed: 0,
    versionsWithoutNotes: 0,
    versionsUnparseable: 0,
    unitsNoImpact: 0,
    itemsMustActConfident: 0,
    itemsMustActAmbiguous: 0,
    itemsShouldKnowConfident: 0,
    itemsShouldKnowAmbiguous: 0,
    itemsUnclassified: 0,
  };
  const message =
    'No published release of npm:zod matches the target version selector "77". Did you mean 4.4.3?';
  const unresolved = (overrides: Partial<WireRow> = {}): WireRow =>
    row({
      targetVersion: "77",
      currentResolvedVersion: "4.3.6",
      versionDelta: "UNKNOWN",
      security: {
        added: [],
        removed: [],
        notAddressed: [],
        introduced: [],
        fixed: [],
        unchanged: [],
      },
      compatibility: undefined,
      dependencyChanges: undefined,
      dependencyIssues: undefined,
      changelog: {
        ...backendResponse.reviews[0]!.changelog,
        riskCoverage: noCoverage,
        statements: {
          items: [],
          coverage: [],
          totalCount: 0,
          matchingCount: 0,
        },
        entries: [],
        sampledEntries: [],
      } as never,
      unknownDetails: [
        { section: "PACKAGE_METADATA", code: "version_not_found", message },
      ],
      ...overrides,
    });
  const render = (
    rows: WireRow[],
    options: {
      verbose?: boolean;
      json?: boolean;
      surface?: "cli" | "mcp";
      minSeverity?: string;
    } = {},
  ): Promise<string> =>
    renderUpgradeReview(
      createMockPackageIntelligenceService({
        packageUpgradeReview: mock(() =>
          Promise.resolve({
            summary: { ...backendResponse.summary, total: rows.length },
            reviews: rows,
          }),
        ),
      }),
      buildPackageUpgradeReviewRequest({
        packages: rows.map((r) => ({
          registry: "npm",
          packageName: r.name,
          currentVersion: r.currentVersion,
          targetVersion: r.targetVersion,
        })),
        verbose: options.verbose,
        format: options.json ? "json" : "text",
        minSeverity: options.minSeverity,
      }),
      { json: options.json === true, surface: options.surface },
    );
  const header = (text: string): string | undefined =>
    text.split("\n").find((line) => line.startsWith("npm:zod "));

  it.each([
    [
      { targetVersion: "latest", targetResolvedVersion: "4.4.3" },
      "npm:zod 4.3.6 -> 4.4.3 (requested latest) (minor)",
    ],
    [
      {
        currentVersion: "4.3",
        currentResolvedVersion: "4.3.6",
        targetVersion: "4.x",
        targetResolvedVersion: "4.4.3",
      },
      "npm:zod 4.3.6 (requested 4.3) -> 4.4.3 (requested 4.x) (minor)",
    ],
    [
      { currentResolvedVersion: "4.3.6", targetResolvedVersion: "4.4.3" },
      "npm:zod 4.3.6 -> 4.4.3 (minor)",
    ],
    [{}, "npm:zod 4.3.6 -> 4.4.3 (minor)"],
    [{ targetVersion: "latest" }, "npm:zod 4.3.6 -> latest (minor)"],
  ])("names the releases for %j in both depths", async (versions, expected) => {
    for (const verbose of [false, true])
      expect(header(await render([row(versions)], { verbose }))).toBe(expected);
  });

  it("addresses follow-up commands to the resolved release", async () => {
    const selected = row({
      targetVersion: "latest",
      targetResolvedVersion: "4.4.3",
    });
    for (const surface of ["cli", "mcp"] as const) {
      const text = await render([selected], { surface });
      expect(text).toContain("npm:zod@4.4.3");
      expect(text).not.toContain("npm:zod@latest");
    }
  });

  it("keeps request and resolved versions in both JSON shapes", async () => {
    const versions = {
      currentVersion: "4.3",
      currentResolvedVersion: "4.3.6",
      targetVersion: "latest",
      targetResolvedVersion: "4.4.3",
    };
    for (const verbose of [false, true]) {
      const parsed = JSON.parse(
        await render([row(versions), unresolved()], { verbose, json: true }),
      );
      expect(parsed.reviews[0]).toMatchObject(versions);
      expect(parsed.reviews[1]).toMatchObject({
        currentResolvedVersion: "4.3.6",
        targetVersion: "77",
        unknownDetails: [{ code: "version_not_found", message }],
      });
      expect(parsed.reviews[1]).not.toHaveProperty("targetResolvedVersion");
    }
  });

  it("states why a batch entry was not reviewed and keeps the others", async () => {
    const text = await render([unresolved(), row()], {
      minSeverity: "high",
    });
    const [failed, reviewed] = text.split("\n\n#2 ");
    expect(failed).toBe(
      [
        "#1 npm:zod 4.3.6 -> 77 (unknown)",
        "  Not reviewed: No published release of npm:zod matches the target version",
        '    selector "77". Did you mean 4.4.3?',
      ].join("\n"),
    );
    expect(reviewed).toContain("npm:zod 4.3.6 -> 4.4.3 (minor)");
    expect(reviewed).toContain("Direct: ");
    expect(reviewed).toContain("Full evidence: ");
  });

  it("does not offer more evidence when nothing was reviewed", async () => {
    expect(await render([unresolved()])).toBe(
      [
        "npm:zod 4.3.6 -> 77 (unknown)",
        "  Not reviewed: No published release of npm:zod matches the target version",
        '    selector "77". Did you mean 4.4.3?',
      ].join("\n"),
    );
  });

  it("lists every reason and names the section of each evidence failure", async () => {
    const text = await render([
      unresolved({
        unknownDetails: [
          { section: "PACKAGE_METADATA", code: "a", message: "First." },
          { section: "CHANGELOG", code: "b", message: "Second ".repeat(12) },
        ],
      }),
    ]);
    expect(text).toEndWith(
      `\n  Not reviewed:\n    First.\n    changelog: ${"Second ".repeat(9)}\n      Second Second Second`.replace(
        / \n/,
        "\n",
      ),
    );
  });

  it("replaces empty tables in detailed batches", async () => {
    const text = await render([row(), unresolved()], { verbose: true });
    expect(text.replace(/\s+/g, " ")).toContain(
      "Across packages: 1 not reviewed | ",
    );
    expect(text).toContain("  npm:zod 4.3.6 -> 77 (unknown) | not reviewed\n");
    expect(text).toEndWith(
      '\n\nnpm:zod 4.3.6 -> 77 (unknown)\n  Not reviewed: No published release of npm:zod matches the target version\n    selector "77". Did you mean 4.4.3?',
    );
    expect(text.match(/Not reviewed: /g)).toHaveLength(1);
  });

  it.each([
    [
      "bundled components",
      {
        security: {
          ...unresolved().security,
          bundledComponents: [
            {
              component: "OpenSSL",
              currentVersions: ["3.3.1"],
              targetVersions: null,
              fixedCount: 0,
              notAddressedCount: 11,
              introducedCount: 0,
              targetAffectedCount: null,
            },
          ],
        },
      },
      "OpenSSL",
    ],
    [
      "dependency issues",
      {
        dependencyIssues: {
          currentTotal: 1,
          targetTotal: 2,
          introducedDeprecated: ["npm:old@1.0.0"],
          introducedDuplicates: [],
          introducedConflicts: [],
          introducedOutdated: [],
        },
      },
      "Dependency issues",
    ],
    [
      "migration guides",
      {
        migrationGuides: [{ url: "https://example.org/guide", label: "Guide" }],
      },
      "https://example.org/guide",
    ],
  ])(
    "keeps a partial review whose only evidence is %s",
    async (_, evidence, shown) => {
      for (const verbose of [false, true])
        for (const rows of [
          [unresolved(evidence)],
          [unresolved(evidence), row()],
        ]) {
          const text = await render(rows, { verbose });
          expect(text).toContain(shown);
          expect(text).toContain("Did you mean 4.4.3?");
          expect(text.toLowerCase()).not.toContain("not reviewed");
          expect(text).toContain(verbose ? "Security\n" : "Full evidence: ");
        }
    },
  );

  it("still reviews a release the backend checked without naming it", async () => {
    const text = await render([
      row({
        currentVersion: "1.0",
        currentResolvedVersion: undefined,
        targetResolvedVersion: "4.4.3",
        unknownDetails: [
          {
            section: "CHANGELOG",
            code: "release_metadata_unavailable",
            message: "The registry lacks release metadata.",
          },
        ],
      }),
    ]);
    expect(text).toContain("npm:zod 1.0 -> 4.4.3 (minor)");
    expect(text).toContain("Direct: ");
    expect(text).toContain("Coverage gaps");
    expect(text).not.toContain("Not reviewed");
  });
});

describe("release statements in a compact upgrade review", () => {
  const compact = async (
    fields: Partial<LeanChangelogStatement>,
    surface: "cli" | "mcp" = "cli",
  ): Promise<string[]> => {
    const backend = structuredClone(backendResponse);
    const changelog = backend.reviews[0]!.changelog;
    changelog.statements!.items = [
      {
        version: "5.0.0",
        source: "CHANGELOG_FILE",
        text: "",
        textTruncated: false,
        classification: { tier: "MUST_ACT", ambiguous: false },
        ...fields,
      } as never,
    ];
    const text = await renderUpgradeReview(
      createMockPackageIntelligenceService({
        packageUpgradeReview: async () => backend,
      }),
      buildPackageUpgradeReviewRequest({
        registry: "npm",
        packageName: "zod",
        currentVersion: "4.3.6",
        targetVersion: "4.4.3",
      }),
      { json: false, surface, terminalWidth: 60 },
    );
    const lines = text.split("\n");
    const start = lines.findIndex((line) => line.startsWith("5.0.0 "));
    return lines.slice(
      start,
      lines.findIndex((line) => line.startsWith("Full evidence")),
    );
  };

  it.each(["cli", "mcp"] as const)(
    "%s: keeps nested items as an indented list with their own markers",
    async (surface) => {
      expect(
        (
          await compact(
            {
              text: "* breaking:\n  * `res.status()` accepts only integers greater than 99 and less than 1000\n    * throws a `RangeError` otherwise\n  - deps: send@1.0.0\n",
            },
            surface,
          )
        ).slice(0, 5),
      ).toEqual([
        "5.0.0 [action] * breaking:",
        "    * `res.status()` accepts only integers greater than 99",
        "      and less than 1000",
        "      * throws a `RangeError` otherwise",
        "    - deps: send@1.0.0",
      ]);
    },
  );

  it("puts the statement below context with nested items, after the heading", async () => {
    expect(
      (
        await compact({
          heading: "Changes",
          context: { text: "* Parent\n  * Detail", textTruncated: false },
          text: "  * Next",
        })
      ).slice(0, 3),
    ).toEqual([
      "5.0.0 [action] Changes * Parent",
      "    * Detail",
      "    * Next",
    ]);
  });

  it("keeps a statement of one line on the line of its version", async () => {
    expect(
      (
        await compact({
          context: { text: "* Parent", textTruncated: false },
          text: "\n* Drops Node 16\n",
        })
      )[0],
    ).toBe("5.0.0 [action] * Parent * Drops Node 16");
  });

  it("marks a nested statement that was cut", async () => {
    const lines = await compact({
      text: "* one\n  * two\n",
      textTruncated: true,
    });
    expect(lines.slice(0, 3)).toEqual([
      "5.0.0 [action] * one",
      "    * two...",
      "Truncated. Use --verbose --json for full text.",
    ]);
  });
});

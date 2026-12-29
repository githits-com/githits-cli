import { afterEach, describe, expect, it } from "bun:test";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { VulnerabilityReport } from "@githits/core-internal";
import { formatPackageVulnerabilitiesTerminal } from "@githits/mcp/internal";
import {
  assertMcpResolveText,
  EXPECTED_MCP_TOOLS,
} from "@githits/mcp/smoke-test";
import {
  assertCliResolveText,
  assertRootHelpStructure,
  assertSearchTerminalText,
  assertTransitiveVulnerabilityText,
  buildMcpParityCommand,
  compareChangelogJson,
  compareChangelogText,
  compareCodeDiffJson,
  compareDependencyJson,
  compareGrepJson,
  compareListJson,
  comparePkgInfoJson,
  comparePkgInfoText,
  compareReadJson,
  compareReadText,
  compareResolveTargetJson,
  compareResolveTargetText,
  compareSearchJson,
  compareSearchText,
  compareUpgradeReviewJson,
  compareUpgradeReviewText,
  compareVulnerabilityJson,
  compareVulnerabilityText,
  EXPECTED_NATIVE_TOP_LEVEL_COMMANDS,
  EXPECTED_STABLE_TOP_LEVEL_COMMANDS,
  EXPECTED_TOP_LEVEL_COMMANDS,
  formatCliLiveCohortSummary,
  JSON_PARITY_FIXTURES,
  normalizePkgInfoComparisonJson,
  parseCliSmokeArgs,
  parseRootHelpCommands,
  vulnerabilityOpening,
} from "./cli-smoke.ts";
import { FAKE_BROWSER_SCRIPT } from "./cli-smoke-login.ts";
import { parseMcpCallArgs } from "./mcp-call.ts";
import { parseMcpSmokeArgs, STABLE_MCP_SMOKE_CONFIG } from "./mcp-smoke.ts";
import { toStdioLaunch } from "./smoke-launch-target.ts";

it.skipIf(process.platform === "win32")(
  "publishes the fake browser log only after writing the URL",
  () => {
    const dir = mkdtempSync(join(tmpdir(), "fake browser "));
    const log = join(dir, "opened.txt");
    const url = "https://example.test/authorize?x=1&y=2";
    try {
      // The shell opens redirects before calling printf. Observe that exact race window.
      const probe =
        'printf() { test ! -e "$FAKE_BROWSER_LOG" || exit 1; command printf "$@"; }';
      execFileSync(
        "/bin/sh",
        ["-c", `${probe}\n${FAKE_BROWSER_SCRIPT}`, "browser", url],
        {
          env: { PATH: dir, FAKE_BROWSER_LOG: log },
        },
      );
      expect(readFileSync(log, "utf8")).toBe(url);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

it("compares matching symbol counts with the names TypeScript lists", () => {
  const report = (file: object, replacement: object) => ({
    bundledAdvisoryGroups: [
      { advisories: [{ matches: [{ members: [file], replacement }] }] },
    ],
  });
  const expected = report(
    { path: "a.so", symbols: ["one", "two"] },
    { version: "2", path: "/a.tgz", sha512: "ab" },
  );
  const native = (matchedSymbolCount: number, version: string) =>
    report({ path: "a.so", matchedSymbolCount }, { version });
  const at = "bundledAdvisoryGroups.0.advisories.0.matches.0";
  const known = [`${at}.replacement.path`, `${at}.replacement.sha512`];
  expect(compareVulnerabilityJson(native(2, "2"), expected)).toEqual({
    known,
    unexpected: [],
  });
  expect(compareVulnerabilityJson(native(3, "4"), expected)).toEqual({
    known,
    unexpected: [
      `${at}.members.0.matchedSymbolCount`,
      `${at}.replacement.version`,
    ],
  });
});

it("reports upgrade review gaps without deleting supported JSON fields", () => {
  expect(parseCliSmokeArgs(["--case", "pkg_upgrade_review"]).caseName).toBe(
    "pkg_upgrade_review",
  );
  const native = {
    reviews: [{ name: "test", changelog: { totalEntries: 3 } }],
  };
  const expected = {
    reviews: [
      {
        name: "test",
        latestVersion: "2.0.0",
        changelog: { totalEntries: 3, statements: { count: 5 } },
      },
    ],
  };
  expect(compareUpgradeReviewJson(native, expected)).toEqual({
    known: [],
    unexpected: ["reviews.0.latestVersion", "reviews.0.changelog.statements"],
  });
  const drift = { reviews: [{ name: "test", changelog: { totalEntries: 2 } }] };
  expect(compareUpgradeReviewJson(drift, expected).unexpected).toEqual([
    "reviews.0.latestVersion",
    "reviews.0.changelog.totalEntries",
    "reviews.0.changelog.statements",
  ]);
  expect(compareUpgradeReviewJson(expected, expected)).toEqual({
    known: [],
    unexpected: [],
  });
});

it("requires upgrade support, publication references and dependency layout", () => {
  const beginning = "Upgrade review - 1 package\n\nnpm:test 1 -> 2 (major)\n";
  const dependencies =
    "Dependencies\n  Direct: 1 added | 0 removed | 0 changed";
  const native =
    beginning +
    [
      "",
      "Security",
      "  Still present direct advisories",
      "    - EXAMPLE-1 high",
      "",
      "Changelog statements",
      "  2 require action",
      "",
      dependencies,
    ].join("\n");
  const expected =
    beginning +
    [
      "",
      "Security",
      "  Still present direct advisories",
      "    - EXAMPLE-1 high [1]",
      "",
      "Advisory sources",
      "  [1] EXAMPLE-1 - https://example.test/advisory",
      "",
      "Changelog statements",
      "  2 require action",
      "",
      dependencies,
    ].join("\n");
  for (const actual of [
    native,
    expected.replace("EXAMPLE-1", "EXAMPLE-2"),
    expected.replace("  Direct: ", " Direct: "),
    expected.replace(" [1]", ""),
  ]) {
    expect(compareUpgradeReviewText(actual, expected).unexpected).toEqual([
      "terminal text",
    ]);
  }
  expect(
    compareUpgradeReviewText(
      native,
      native.replace(
        "Security",
        "Upstream security support\n  Target: unconfirmed\n\nSecurity",
      ),
    ).unexpected,
  ).toEqual(["terminal text"]);
  const row = { security: { added: [{}] } };
  expect(
    compareUpgradeReviewJson(
      { reviews: [row] },
      {
        reviews: [
          {
            lifecycle: { target: {} },
            security: { added: [{ advisoryPublications: [] }] },
          },
        ],
      },
    ).unexpected.sort(),
  ).toEqual([
    "reviews.0.lifecycle",
    "reviews.0.security.added.0.advisoryPublications",
  ]);
  expect(compareUpgradeReviewText(expected, expected)).toEqual({
    known: [],
    unexpected: [],
  });
});

it("rejects missing guide links, statement counts and reordered triage rows", () => {
  const rows = ["  npm:a 1 -> 2 (major)", "  npm:b 1 -> 2 (major)"];
  const expected = [
    ...rows,
    "  2 require action",
    "  Migration guide: https://example.test",
  ].join("\n");
  for (const actual of [
    expected.replace("2 require", "1 require"),
    expected.replace(rows.join("\n"), [...rows].reverse().join("\n")),
    expected.split("  Migration guide")[0]!,
  ]) {
    expect(compareUpgradeReviewText(actual, expected).unexpected).toEqual([
      "terminal text",
    ]);
  }
});

it("compares wrapped upgrade rows without ignoring ranking or quoted evidence", () => {
  const title = "Batch triage - statement totals";
  const name = "  npm:example 1 -> 2 (major)";
  const actual = [
    title,
    "",
    name,
    "    3 act | 1 labeled",
    "    no impact",
    "    not deprecated",
    "    GitHits hasn't checked all the release notes yet.",
    "    For the target release, please retry later with githits pkg changelog npm:example@2",
  ].join("\n");
  const expected = [
    title,
    `${name} | 3 act | 1 labeled no impact | not deprecated`,
    "    GitHits hasn't checked all the release notes yet. For the target release,",
    "    please retry later with githits pkg changelog npm:example@2",
  ].join("\n");
  expect(compareUpgradeReviewText(actual, expected).unexpected).toEqual([]);
  expect(
    compareUpgradeReviewText(actual.replace("3 act", "2 act"), expected)
      .unexpected,
  ).toEqual(["terminal text"]);
  const quote = "Changelog statements\n  1.0\n    * [!removal] Old API removed";
  expect(
    compareUpgradeReviewText(
      quote,
      quote.replace("API removed", "API\n      removed"),
    ).unexpected,
  ).toEqual([]);
  expect(
    compareUpgradeReviewText(quote, quote.replace("removed", "deprecated"))
      .unexpected,
  ).toEqual(["terminal text"]);
});

it("requires both commit analysis and classification notices", () => {
  const report = (kind: string) => ({
    reviews: [{ changelog: { analysis: [{ kind }] } }],
  });
  const native = { reviews: [{ changelog: {} }] };
  expect(
    compareUpgradeReviewJson(native, report("commit_analysis_unavailable"))
      .unexpected,
  ).toEqual(["reviews.0.changelog.analysis"]);
  expect(
    compareUpgradeReviewJson(native, report("classification_incomplete"))
      .unexpected,
  ).toEqual(["reviews.0.changelog.analysis"]);
});

it("requires exact resolver addresses and isolates secondary identity and numeric precision", () => {
  expect(parseCliSmokeArgs(["--case", "resolve_target"]).caseName).toBe(
    "resolve_target",
  );
  const replay = "https://go.googlesource.com/time";
  const canonical = "googlesource:go.googlesource.com/time";
  const expected = {
    best: replay,
    protectedMatches: [replay],
    candidates: [
      {
        target: replay,
        canonicalKey: canonical,
        score: 0.9199999999999999,
        repositoryUrl: replay,
        stars: 9,
      },
    ],
  };
  const actual = {
    best: canonical,
    protectedMatches: [canonical],
    candidates: [
      { target: canonical, score: 0.92, repositoryUrl: replay, stars: 9 },
    ],
  };
  const comparison = compareResolveTargetJson(actual, expected);
  expect(comparison.unexpected).toEqual([
    "best",
    "protectedMatches.0",
    "candidates.0.target",
    "candidates.0.canonicalKey",
  ]);
  expect(comparison.known).toEqual(["candidates.0.score (wire rounding)"]);
  expect(compareResolveTargetJson(expected, expected)).toEqual({
    known: [],
    unexpected: [],
  });
  const matching = {
    ...expected,
    candidates: [
      { target: replay, score: 0.91, repositoryUrl: replay, stars: 10 },
    ],
  };
  expect(compareResolveTargetJson(matching, expected)).toEqual({
    known: ["candidates.0.canonicalKey"],
    unexpected: ["candidates.0.score", "candidates.0.stars"],
  });
  const referenceText = `Targets:\n  1. ${replay} [exact] · repository · repo ${replay}\n`;
  expect(
    compareResolveTargetText(
      referenceText.replace(replay, canonical),
      referenceText,
    ).unexpected,
  ).toEqual(["terminal text"]);
  expect(
    compareResolveTargetText(referenceText, referenceText).unexpected,
  ).toEqual([]);
});

it("requires changelog analysis, coverage and statement citations", () => {
  expect(parseCliSmokeArgs(["--case", "pkg_changelog"]).caseName).toBe(
    "pkg_changelog",
  );
  expect(compareChangelogJson({}, { analysis: [], statements: {} })).toEqual({
    known: [],
    unexpected: ["analysis", "statements"],
  });
  const sparse = { statements: { items: [{}], coverage: [{}] } };
  const full = {
    statements: {
      items: [{ commits: ["abc"], commitsOmitted: 1 }],
      coverage: [{ generation: { status: "generated" } }],
    },
  };
  const paths = [
    "statements.items.0.commits",
    "statements.items.0.commitsOmitted",
    "statements.coverage.0.generation",
  ];
  expect(compareChangelogJson(sparse, full).unexpected.sort()).toEqual(
    paths.sort(),
  );
  const review = (changelog: unknown) => ({ reviews: [{ changelog }] });
  expect(
    compareUpgradeReviewJson(review(sparse), review(full)).unexpected.sort(),
  ).toEqual(paths.map((path) => `reviews.0.changelog.${path}`));
  const notice =
    "    Commit-based changelog analysis was unavailable (budget).";
  for (const compare of [compareChangelogText, compareUpgradeReviewText]) {
    expect(compare("1.0", `1.0\n${notice}`).unexpected).toEqual([
      "terminal text",
    ]);
  }
});

it("rejects missing advisory publications, report details and artifact evidence", () => {
  const advisory = {
    sourcePublisher: "Go",
    sourceId: "GO-1",
    advisoryUrl: "https://example.test/1",
  };
  const expected = {
    advisories: [
      {
        ...advisory,
        advisoryPublications: [{ url: advisory.advisoryUrl }],
        assessmentComplete: true,
      },
    ],
    related: { advisories: [advisory] },
    sourceDetails: [],
    bundledSourceDetails: [],
    bundledAdvisoryGroups: [
      { artifactDigest: "digest", advisories: [{ advisoryPublications: [] }] },
    ],
  };
  const actual = {
    advisories: [{ advisoryUrl: "https://osv.dev/vulnerability/GO-1" }],
    related: { advisories: [{}] },
    bundledAdvisoryGroups: [{ advisories: [{}] }],
  };
  const diff = compareVulnerabilityJson(actual, expected);
  expect(diff.known).toEqual([]);
  expect(diff.unexpected.sort()).toEqual(
    [
      "advisories.0.advisoryPublications",
      "advisories.0.advisoryUrl",
      "advisories.0.assessmentComplete",
      "advisories.0.sourceId",
      "advisories.0.sourcePublisher",
      "bundledAdvisoryGroups.0.advisories.0.advisoryPublications",
      "bundledAdvisoryGroups.0.artifactDigest",
      "bundledSourceDetails",
      "related.advisories.0.sourceId",
      "related.advisories.0.sourcePublisher",
      "related.advisories.0.advisoryUrl",
      "sourceDetails",
    ].sort(),
  );
  for (const line of [
    "Use --details for full advisory texts.",
    "Use details=true for full advisory texts.",
    "    GO GO-1  https://example.test/1",
  ]) {
    expect(
      compareVulnerabilityText("package\n", `package\n${line}\n`).unexpected,
    ).toEqual(["terminal text"]);
  }
});

it("compares the opening verdict of a vulnerability report", () => {
  expect(
    vulnerabilityOpening(
      "pkg @ 1.0.0 | pypi\n2 advisories affect bundled components (1 high, 1\nlow); none are known to affect the package itself.\nAdvisory sources: x.\n",
    ),
  ).toBe(
    "2 advisories affect bundled components (1 high, 1 low); none are known to affect the package itself.",
  );
});

it("keeps vulnerability comparison gaps separate from changed package evidence", () => {
  expect(parseCliSmokeArgs(["--case", "pkg_vulns"]).caseName).toBe("pkg_vulns");
  const expected = {
    summary: { assessmentComplete: true, total: 4 },
    advisories: [
      { id: "GHSA-example", evidence: [{ kind: "PACKAGE_VERSION" }] },
    ],
  };
  const actual = {
    summary: { total: 4 },
    advisories: [{ id: "GHSA-example" }],
  };
  expect(compareVulnerabilityJson(actual, expected)).toEqual({
    known: [],
    unexpected: ["summary.assessmentComplete", "advisories.0.evidence"],
  });
  expect(
    compareVulnerabilityJson({ ...actual, summary: { total: 3 } }, expected)
      .unexpected,
  ).toContain("summary.total");
  expect(compareVulnerabilityJson(expected, expected)).toEqual({
    known: [],
    unexpected: [],
  });

  expect(
    compareVulnerabilityJson(
      {},
      { bundledUpgradeGuidance: { status: "CHECKS_IN_PROGRESS" } },
    ),
  ).toEqual({ known: [], unexpected: ["bundledUpgradeGuidance"] });
  const artifact = "  SQLite 3.51.0 (Linux x64)";
  const candidate = `${artifact}\n    Upgrade: example 2 bundles SQLite 3.55.1,\n    fixes 2 of 3`;
  expect(compareVulnerabilityText(artifact, candidate)).toEqual({
    known: [],
    unexpected: ["terminal text"],
  });
  expect(
    compareVulnerabilityText(artifact, `${candidate}\n    Advisories: CVE-new`)
      .unexpected,
  ).toEqual(["terminal text"]);
  const withGuidance = [
    artifact,
    "  Upstream SQLite releases (checked 2026-12-15)",
    "    Fixed in 3.54.1: CVE-1",
    "    An upstream fix helps only once this package ships a build that includes it.",
    "  zlib 1.0 (Linux x64)",
    "  Incomplete check: Catalog unavailable.",
    "  GitHits has not finished checking newer package releases for these fixes.",
    "Use --verbose for bundled advisory evidence.",
  ].join("\n");
  const nativeFiles = "  SQLite\n    File: a.so\n    CVE-1";
  const matches = "  SQLite\n    CVE-1\n      File: a.so (1 matching symbol)";
  expect(compareVulnerabilityText(nativeFiles, matches).unexpected).toEqual([
    "terminal text",
  ]);
  const checks =
    "\n\n  Upgrade to demo 2.0\n    1 new advisory\n      IDs: CVE-2";
  expect(compareVulnerabilityText(matches + checks, matches)).toEqual({
    known: ["checks of an upgrade as a whole"],
    unexpected: [],
  });
  expect(
    compareVulnerabilityText(
      matches + checks,
      matches + checks.replace("CVE-2", "CVE-3"),
    ).unexpected,
  ).toEqual(["terminal text"]);
  const hint = `${matches}\n\nUse --details for full advisory texts`;
  expect(
    compareVulnerabilityText(
      `${hint}.`,
      `${hint}, except for bundled components.`,
    ),
  ).toEqual({
    known: ["bundled exception in the details hint"],
    unexpected: [],
  });
  expect(
    compareVulnerabilityText(nativeFiles.replace("a.so", "b.so"), matches)
      .unexpected,
  ).toEqual(["terminal text"]);
  expect(
    compareVulnerabilityText(nativeFiles.replace("a.so", "b.so"), nativeFiles)
      .unexpected,
  ).toEqual(["terminal text"]);
  const withoutGuidance = `${artifact}\n  zlib 1.0 (Linux x64)\nUse --verbose for bundled advisory evidence.`;
  expect(compareVulnerabilityText(withoutGuidance, withGuidance)).toEqual({
    known: [],
    unexpected: ["terminal text"],
  });
  expect(
    compareVulnerabilityText(
      withoutGuidance.replace("3.51.0", "3.52.0"),
      withGuidance,
    ).unexpected,
  ).toEqual(["terminal text"]);
  for (const note of [
    "GitHits still needs to recheck the files shipped in this package version.",
    "GitHits could not check which newer versions of this package are available.",
    "GitHits has not finished checking newer package releases for these fixes.",
    "Upstream fix unknown for some advisories.",
  ])
    expect(
      compareVulnerabilityText(artifact, `${artifact}\n  ${note}`),
    ).toEqual({ known: [], unexpected: ["terminal text"] });
  const nativeText = "package\n\n  high  GHSA-example  [affects this version]";
  const tsText =
    "package\n\n  high  GHSA-example [1]  [affects this version]\n\nAdvisory sources\n  [1] a source\n\nUse details=true for full advisory texts.";
  expect(compareVulnerabilityText(nativeText, tsText)).toEqual({
    known: [],
    unexpected: ["terminal text"],
  });
  expect(
    compareVulnerabilityText(nativeText.replace("high", "low"), tsText)
      .unexpected,
  ).toEqual(["terminal text"]);

  const advisory = { osvId: "GO-2025-0001", summary: "Summary" };
  const report: VulnerabilityReport = {
    package: { registry: "NPM", name: "fixture", version: "1.0.0" },
    security: {
      affectedVulnerabilityCount: 1,
      regularAffectedVulnerabilityCount: 0,
      nonAffectingVulnerabilityCount: 0,
      allVulnerabilityCount: 1,
      bundledAdvisoryGroups: [
        {
          component: "Go standard library",
          componentVersion: "1.23.0",
          platform: "linux-x64",
          artifactPath: "/archive.tgz",
          matchBasis: "LINKED_CODE",
          uncertaintyFlags: [],
          upstreamCommit: null,
          memberPaths: ["package/bin/fixture"],
          advisoryCount: 1,
          componentAdvisories: [
            {
              advisoryId: advisory.osvId,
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
        },
      ],
    },
    bundled: { vulnerabilities: [advisory] },
  };
  const bundled = formatPackageVulnerabilitiesTerminal(report, {
    verbose: true,
  });
  const bundledWithSource = formatPackageVulnerabilitiesTerminal(
    {
      ...report,
      bundled: {
        vulnerabilities: [
          {
            ...advisory,
            advisoryPublications: [
              {
                advisoryId: advisory.osvId,
                originalId: advisory.osvId,
                sourcePublisher: "Go",
                url: "https://pkg.go.dev/vuln/GO-2025-0001",
              },
            ],
          },
        ],
      },
    },
    { verbose: true },
  );
  expect(bundledWithSource).toContain(
    "    GO-2025-0001 [1] | unrated\n      Summary",
  );
  expect(compareVulnerabilityText(bundled, bundledWithSource)).toEqual({
    known: [],
    unexpected: ["terminal text"],
  });
  expect(
    compareVulnerabilityText(
      bundled.replace("Summary", "Other summary"),
      bundledWithSource,
    ).unexpected,
  ).toEqual(["terminal text"]);
  const cliWithActions = [
    nativeText,
    "",
    "Use --verbose for complete evidence.",
    "Use --details for full advisory texts.",
  ].join("\n");
  expect(
    compareVulnerabilityText(
      cliWithActions.replace(/Use --verbose .*\n/, ""),
      cliWithActions,
    ),
  ).toEqual({
    known: [],
    unexpected: ["terminal text"],
  });
  const withRelated = [
    nativeText,
    "",
    "Related vulnerabilities (package applicability unproved)",
    "  high  GHSA-related",
    "    reason   Related findings are not established as affecting this package",
    "",
    "  high  CVE-related",
    "",
    "Related findings are not established as affecting this package.",
    "",
    "Use --details for full advisory texts.",
  ].join("\n");
  const regularWithReason = `${nativeText}\n\nRelated findings are not established as affecting this package.`;
  expect(compareVulnerabilityText(regularWithReason, withRelated)).toEqual({
    known: [],
    unexpected: ["terminal text"],
  });
  expect(compareVulnerabilityText(nativeText, withRelated).unexpected).toEqual([
    "terminal text",
  ]);
});

it("requires code diff correspondence and partial error identity", () => {
  expect(parseCliSmokeArgs(["--case", "code_diff"]).caseName).toBe("code_diff");
  const expected = {
    from: { releaseCorrespondence: null },
    to: { releaseCorrespondence: "unverified" },
  };
  expect(compareCodeDiffJson({ from: {}, to: {} }, expected)).toEqual({
    known: [],
    unexpected: ["from.releaseCorrespondence", "to.releaseCorrespondence"],
  });
  expect(compareCodeDiffJson(expected, expected)).toEqual({
    known: [],
    unexpected: [],
  });
  expect(
    compareCodeDiffJson(
      { from: { releaseCorrespondence: "unverified" }, to: expected.to },
      expected,
    ).unexpected,
  ).toEqual(["from.releaseCorrespondence"]);
  expect(
    compareCodeDiffJson(
      { details: { side: "to" } },
      { details: { side: "from", codeDiffResolution: { from: "a", to: "b" } } },
    ),
  ).toEqual({
    known: [],
    unexpected: ["details.side", "details.codeDiffResolution"],
  });
});

it("requires the dependency registry repository when supplied", () => {
  expect(
    compareDependencyJson({}, { registryRepository: { id: "maven:central" } }),
  ).toEqual({ known: [], unexpected: ["registryRepository"] });
});

it("requires typed dependency alternatives and retry actions", () => {
  expect(parseCliSmokeArgs(["--case", "pkg_deps"]).caseName).toBe("pkg_deps");
  const expected = {
    code: "VERSION_NOT_FOUND",
    details: {
      requestedVersion: "99.0.0",
      availablePackageVersions: ["5.0.0"],
      action: "Try: githits pkg deps npm:express@5.0.0",
    },
  };
  const withoutTypedRecovery = {
    ...expected,
    details: { requestedVersion: "99.0.0" },
  };
  expect(compareDependencyJson(withoutTypedRecovery, expected)).toEqual({
    known: [],
    unexpected: ["details.availablePackageVersions", "details.action"],
  });
  expect(compareDependencyJson(expected, expected)).toEqual({
    known: [],
    unexpected: [],
  });
  expect(
    compareDependencyJson(
      {
        ...expected,
        details: { ...expected.details, action: "Use a different version." },
      },
      expected,
    ).unexpected,
  ).toEqual(["details.action"]);
});

it("normalizes refreshing package info fields while preserving gaps and source dates", () => {
  expect(
    normalizePkgInfoComparisonJson({
      results: [
        {
          target: "npm:express",
          info: {
            licenseInfo: { releaseValue: "MIT" },
            publishedAt: "2024-12-05",
            downloads: { lastMonth: 123, refreshedAt: "2026-12-08" },
            github: { stars: 45, lastPushedAt: "2026-12-07" },
            vulnerabilities: {
              assessmentComplete: true,
              coverageGaps: [{ message: "Synthetic coverage gap" }],
              assessmentStatus: "NON_AFFECTING",
            },
          },
        },
      ],
    }),
  ).toEqual({
    results: [
      {
        target: "npm:express",
        info: {
          licenseInfo: { releaseValue: "MIT" },
          publishedAt: "2024-12-05",
          downloads: { lastMonth: "number", refreshedAt: "string" },
          github: { stars: "number", lastPushedAt: "2026-12-07" },
          vulnerabilities: {
            assessmentComplete: true,
            coverageGaps: [{ message: "Synthetic coverage gap" }],
            assessmentStatus: "NON_AFFECTING",
          },
        },
      },
    ],
  });
  expect(parseCliSmokeArgs(["--case", "pkg_info"]).caseName).toBe("pkg_info");
  expect(parseMcpSmokeArgs(["--case", "pkg_info"]).caseName).toBe("pkg_info");
});

it("compares available package evidence and reports missing observations by position", () => {
  const info = {
    licenseInfo: { releaseValue: "MIT" },
    recentChanges: [{ version: "1" }],
    advisoryHistory: { recent: [{ id: "A" }] },
  };
  const actual = { results: [{ info }, { info }] };
  const expected = {
    results: [
      { info },
      {
        info: {
          ...info,
          licenseInfo: {
            releaseValue: "MIT",
            publisherEvidence: { observations: [] },
          },
        },
      },
    ],
  };
  expect(comparePkgInfoJson(actual, expected)).toEqual({
    known: [],
    unexpected: ["results.1.info.licenseInfo.publisherEvidence"],
  });
  expect(
    comparePkgInfoJson({ results: [{ info: {} }] }, { results: [{ info }] })
      .unexpected,
  ).toEqual([
    "results.0.info.licenseInfo",
    "results.0.info.recentChanges",
    "results.0.info.advisoryHistory",
  ]);
  expect(
    comparePkgInfoJson(
      {
        results: [
          {
            info: {
              ...info,
              licenseInfo: { releaseValue: "ISC", explanation: "Declared" },
            },
          },
        ],
      },
      { results: [{ info }] },
    ),
  ).toEqual({
    known: ["results.0.info.licenseInfo.explanation"],
    unexpected: ["results.0.info.licenseInfo.releaseValue"],
  });
});

it("requires assessment, registry evidence and source checks on every route", () => {
  const actual = { results: [{ info: { vulnerabilities: {} } }] };
  const expected = {
    results: [
      {
        info: {
          registryRepository: {},
          registryLatestDifference: {},
          vulnerabilities: {
            assessmentComplete: false,
            assessmentReasons: ["INVALID_RANGE"],
            corpusChecks: { OSV_PACKAGES: { state: "READ" } },
            coverageGaps: [{ message: "Invalid range" }],
          },
        },
      },
    ],
  };
  const fields = [
    "results.0.info.registryRepository",
    "results.0.info.registryLatestDifference",
    "results.0.info.vulnerabilities.assessmentComplete",
    "results.0.info.vulnerabilities.assessmentReasons",
  ];
  expect(comparePkgInfoJson(actual, expected)).toEqual({
    known: [],
    unexpected: [
      ...fields,
      "results.0.info.vulnerabilities.corpusChecks",
      "results.0.info.vulnerabilities.coverageGaps",
    ],
  });
});

it("requires recent changes, license context and publisher statements", () => {
  const expected =
    "License context  MIT\nPackage registry  registry\n\nLicense evidence\n  Publisher license (RELEASE): MIT\n\nRecent changes\n  1.0.0";
  const native =
    "License context  MIT\nPackage registry  registry\n\nLicense evidence\n\nRecent changes\n  1.0.0";
  expect(comparePkgInfoText(native, expected)).toEqual({
    known: [],
    unexpected: ["terminal text"],
  });
  for (const changed of [
    native.replace("1.0.0", "2.0.0"),
    native.split("Recent changes")[0]!,
    native.replace("License context  MIT\n", ""),
    native.replace("Package registry  registry\n", ""),
  ]) {
    expect(comparePkgInfoText(changed, expected).unexpected).toEqual([
      "terminal text",
    ]);
  }
});

it("compares archive retrieval evidence except for the reader revision", () => {
  const digest = "a".repeat(64);
  const title = "  Archive SHA-256:";
  const native = `${title}\n    ${digest}`;
  const expected = `${native}\n    (reader revision 1)`;
  expect(comparePkgInfoText(native, expected)).toEqual({
    known: ["archive reader revision"],
    unexpected: [],
  });
  expect(
    comparePkgInfoText(native.replace(digest, "b".repeat(64)), expected)
      .unexpected,
  ).toEqual(["terminal text"]);
  const evidence = (retrieval: object) => ({
    results: [
      {
        info: {
          licenseInfo: { publishedArtifacts: [{ files: [{ retrieval }] }] },
        },
      },
    ],
  });
  const result = comparePkgInfoJson(
    evidence({}),
    evidence({ archiveSha256: digest, readerRevision: 1 }),
  );
  expect(result.known).toEqual([
    "results.0.info.licenseInfo.publishedArtifacts.0.files.0.retrieval.readerRevision",
  ]);
  expect(result.unexpected).toEqual([
    "results.0.info.licenseInfo.publishedArtifacts.0.files.0.retrieval.archiveSha256",
  ]);
});

describe("CLI search smoke contract", () => {
  const valid = `No results available yet.

- npm:n8n
  indexing: code, repository docs; available: n8n.io docs (1,480 pages; capped);
  indexed: versions 2.26.9, 2.26.5, 2.23.2 +2, refs HEAD, master

Follow-up:
  githits search-status smoke-ref --wait 20000`;
  const completedWithTargetReadiness = `No results found.

- npm:express@4.18.2
  searched: repository docs

Follow-up:
  Try: shorten or broaden query; use githits grep.`;
  const completed = `Found 1 code result.

[1] npm:express@5.2.1 lib/application.js [repo code]`;
  const completedDocs = `Found 1 documentation result.

[1] page-1 [docs page] npm:express - docs.example.com/getting-started - Getting started | API - section`;

  it.each(["code", "repository docs", "no results on this page"])(
    "rejects redundant Sources qualifier %s",
    (qualifier) => {
      const text = completed.replace(
        "\n\n[1]",
        `\n\nSources:\n  - github:expressjs/express@12345678 (${qualifier})\n\n[1]`,
      );
      expect(() => assertSearchTerminalText(text, "search")).toThrow(
        "Sources contains redundant category or zero-hit qualifiers",
      );
    },
  );

  it("rejects a fractional wait in a native status action", () => {
    expect(() =>
      assertSearchTerminalText(
        valid.replace("--wait 20000", "--wait 20.5"),
        "search",
      ),
    ).toThrow("invalid native status action");
  });

  it("accepts outcome-first text with CLI-native actions", () => {
    expect(valid.split("\n")[0]).toBe("No results available yet.");
    expect(valid).toContain("- npm:n8n");
    expect(valid).toContain("  indexing: code, repository docs; available:");
    expect(valid).not.toContain("Search smoke-ref");
    expect(valid).toContain(
      "Follow-up:\n  githits search-status smoke-ref --wait 20000",
    );
    expect(() => assertSearchTerminalText(valid, "search")).not.toThrow();
    expect(() =>
      assertSearchTerminalText(
        "No results found.\nFollow-up:\n  Try: shorten or broaden query; use githits grep.",
        "search",
      ),
    ).not.toThrow();
    expect(() =>
      assertSearchTerminalText(
        "No result snapshot available.\nFollow-up:\n  Search again later.",
        "search",
      ),
    ).not.toThrow();
  });

  it.each([
    [`Warning: indexing\n${valid}`, "non-outcome text"],
    [`${completed}\nstatus: indexing`, "lifecycle status"],
    [
      completed.replace(" lib/application.js [repo code]", ""),
      "missing result follow-up",
    ],
    ["Found 1 code result.", "missing result follow-up"],
  ])("rejects invalid search text", (text, message) => {
    expect(() => assertSearchTerminalText(text, "search")).toThrow(message);
  });

  it("accepts completed hit text without a target group", () => {
    expect(() => assertSearchTerminalText(completed, "search")).not.toThrow();
  });

  it("accepts unified repository headers with focused or equal evidence", () => {
    expect(() =>
      assertSearchTerminalText(
        "Found 1 code result.\n\n" +
          "[1] github:owner/repo@abc123 packages/pkg/src/compact.ts:920-930 [repo code] - compact (function at lines 858-964)\n" +
          "  // Merge into single summary",
        "search",
      ),
    ).not.toThrow();
    expect(() =>
      assertSearchTerminalText(
        "Found 1 symbol result.\n\n" +
          "[1] github:owner/repo@abc123 packages/pkg/src/compact.ts:858-964 [repo symbol] - compact (function)",
        "search",
      ),
    ).not.toThrow();
  });

  it("accepts structural search evidence text", () => {
    const structuralText =
      "Found 1 code result.\n\n" +
      "[1] npm:express@4.18.2 lib/client.ts:142-145 [repo code]\n" +
      "  - class Client | lines 20-220\n" +
      "    - method Client.send | lines 120-165\n" +
      "  ... lines omitted before\n" +
      "  142 |     const indexingRef = request;\n" +
      "> 143 | ...    if (response.status === 429) {...\n" +
      "  144 |       return retry(request);\n" +
      "  145 | \n" +
      "  ... lines omitted after";
    expect(() =>
      assertSearchTerminalText(structuralText, "search"),
    ).not.toThrow();
  });

  it("accepts compact path matches but rejects their arbitrary numbered snippets", () => {
    const path =
      "Found 1 code result.\n\n[1] npm:express@4.21.2 examples/route-middleware/index.js [repo code, path match]";
    expect(() => assertSearchTerminalText(path, "search")).not.toThrow();
    expect(() =>
      assertSearchTerminalText(
        `${path}\n  50 | function andRestrictTo(role) {`,
        "search",
      ),
    ).toThrow("path-only hit contains an arbitrary source snippet");
    expect(() =>
      assertSearchTerminalText(
        path +
          "\n\n[2] npm:express@4.21.2 lib/router/index.js:303-307 [repo code]\n> 305 | // route",
        "search",
      ),
    ).not.toThrow();
  });

  it("accepts completed documentation hit text without a target group", () => {
    expect(() =>
      assertSearchTerminalText(completedDocs, "search"),
    ).not.toThrow();
  });

  it("accepts documentation hits that disclose a missing source URL", () => {
    expect(() =>
      assertSearchTerminalText(
        "Found 1 documentation result.\n\n[1] page-1 [docs page] npm:express - source URL unavailable - README",
        "search",
      ),
    ).not.toThrow();
  });

  it("accepts wrapped documentation and repository title tails", () => {
    expect(() =>
      assertSearchTerminalText(
        "Found 1 code result and 1 documentation result.\n\n" +
          "[1] page-1 [docs page] npm:express - docs.example.com/getting-started -\n" +
          "  A long documentation title\n\n" +
          "[2] npm:express@5.2.1 lib/application.js [repo code] -\n" +
          "  A long repository title",
        "search",
      ),
    ).not.toThrow();
  });

  it("accepts a wrapped repository title without a documentation hit", () => {
    expect(() =>
      assertSearchTerminalText(
        "Found 1 code result.\n\n" +
          "[1] npm:express@5.2.1 lib/application.js [repo code] -\n" +
          "  A long repository title",
        "search",
      ),
    ).not.toThrow();
  });

  it.each([
    [
      "Found 1 code result.\n\n[1] npm:express@5.2.1 location unavailable [repo code]\n  This payload mentions githits code read but has no locator",
    ],
    [
      "Found 1 code result.\n\n[1] npm:express@5.2.1 location unavailable [repo code]\n  githits code read 'npm:express@5.2.1' --lines 1-10",
    ],
    [
      "Found 1 code result.\n\n[1] npm:express@5.2.1 location unavailable [repo code]\n  ordinary title\n  githits code read 'npm:express@5.2.1' 'index.js'",
    ],
    [
      "Found 1 code result.\n\n[1] page-1 [docs page] npm:express - README\n" +
        "  githits docs read --lines 1-10",
    ],
    [
      "Found 1 code result.\n\n[1] page-1 [docs page] npm:express -\n" +
        "  README without a source locator",
    ],
    [
      "Found 1 code result.\n\n[1] page ID unavailable [docs page] npm:express - docs.example.com/readme -\n" +
        "  Wrapped title without a page locator",
    ],
    [
      "Found 1 code result.\n\n[1] npm:express@5.2.1 location unavailable [repo code] -\n" +
        "  Wrapped title without a locator",
    ],
    [
      "Found 1 code result.\n\n[1] npm:express@5.2.1 lib/application.js [repo code] -",
    ],
    [
      "Found 1 code result.\n\n[1] compact - function defined at packages/pkg/src/compact.ts:858-964",
    ],
    [
      "Found 1 code result.\n\n" +
        "[1] compact - function defined at packages/pkg/src/compact.ts:858-964\n" +
        "  github:owner/repo@abc123 evidence at 920-930 [repo code]",
    ],
    [
      "Found 1 code result.\n\n[1] compact - function defined at location unavailable\n" +
        "  github:owner/repo@abc123 evidence at 920-930 [repo code]",
    ],
  ])("rejects incomplete or prose-only hit follow-ups", (text) => {
    expect(() => assertSearchTerminalText(text, "search")).toThrow(
      "missing result follow-up or next action",
    );
  });

  it.each([
    [
      "Fix",
      "No results found.\n\n- npm:missing@1.0.0\n  Fix: verify the package coordinate.",
    ],
    [
      "Try",
      "No results found.\n\n- npm:missing latest\n  Try: npm:missing@1.0.0",
    ],
  ])(
    "accepts target-local %s recovery without a hit or Next",
    (_kind, text) => {
      expect(() => assertSearchTerminalText(text, "search")).not.toThrow();
    },
  );

  it("accepts terminal target rows with a global rerun action", () => {
    expect(() =>
      assertSearchTerminalText(
        "No results found.\nSearch failed.\n\n" +
          "- npm:express@4.18.2\n" +
          "  searched: code; not found: symbols\n\n" +
          "Follow-up:\n  Search again later.",
        "search",
      ),
    ).not.toThrow();
  });

  it.each([
    "ready",
    "pending",
    "provisional",
    "older snapshot",
    "package not found: code",
  ])("recognizes grouped target state detail: %s", (detail) => {
    expect(() =>
      assertSearchTerminalText(
        `No results found.\n\n- npm:express@4.18.2\n  ${detail}\n\nFollow-up:
  Search again later.`,
        "search",
      ),
    ).not.toThrow();
  });

  it.each([
    "ready",
    "pending",
    "provisional",
    "older snapshot",
    "package not found: code",
  ])("rejects ungrouped target state detail: %s", (detail) => {
    expect(() =>
      assertSearchTerminalText(
        `No results found.\n  ${detail}\n\nFollow-up:
  Search again later.`,
        "search",
      ),
    ).toThrow("readiness details must be grouped under a target");
  });

  it("accepts completed target readiness without a search session", () => {
    expect(() =>
      assertSearchTerminalText(completedWithTargetReadiness, "search"),
    ).not.toThrow();
  });

  it("requires using details to remain grouped under a target", () => {
    expect(() =>
      assertSearchTerminalText(
        valid.replace(
          "- npm:n8n\n  indexing: code, repository docs; available: n8n.io docs (1,480 pages;",
          "  using: 2.26.9 while 2.36.7 indexes",
        ),
        "search",
      ),
    ).toThrow("readiness details must be grouped under a target");
  });

  it("rejects a separate search session summary", () => {
    expect(() =>
      assertSearchTerminalText(
        `${valid}\nSearch another-ref | 0/1 target ready`,
        "search",
      ),
    ).toThrow("separate Search <ref> session summary");
  });

  it.each([
    ["Ready:", "legacy flat section Ready:"],
    ["Waiting:", "legacy flat section Waiting:"],
    [
      "Available but not searched:",
      "legacy flat section Available but not searched:",
    ],
    ["Indexed alternatives:", "legacy flat section Indexed alternatives:"],
    ["Evidence may change.", "vague evidence policy prose"],
    ["Do not repeat search.", "repeat policy prose"],
    ["Do not poll this session.", "poll policy prose"],
  ])("rejects superseded top-level search text %s", (line, message) => {
    expect(() =>
      assertSearchTerminalText(`${valid}\n${line}`, "search"),
    ).toThrow(message);
  });

  it("rejects duplicate lifecycle, status, and Next lines", () => {
    expect(() =>
      assertSearchTerminalText(`${valid}\nNo results available yet.`, "search"),
    ).toThrow("duplicate outcome lines");
    expect(() =>
      assertSearchTerminalText(`${valid}\nstatus: indexing`, "search"),
    ).toThrow("duplicated lifecycle status line");
    expect(() =>
      assertSearchTerminalText(
        `${valid}\nFollow-up:
  githits search-status other --wait 20000`,
        "search",
      ),
    ).toThrow("duplicated footer section");
  });

  it("rejects target diagnostics and missing target grouping", () => {
    expect(() =>
      assertSearchTerminalText(`${valid}\nsearchRef=leaked`, "search"),
    ).toThrow("leaked searchRef detail");
    expect(() =>
      assertSearchTerminalText(`${valid}\nindexingRef=leaked`, "search"),
    ).toThrow("leaked indexingRef");
    expect(() =>
      assertSearchTerminalText(
        valid.replace(
          "  indexing: code, repository docs; available: n8n.io docs (1,480 pages;",
          "  available: versions 2.36.7",
        ),
        "search",
      ),
    ).not.toThrow();
    expect(() =>
      assertSearchTerminalText(valid.replace("- npm:n8n\n", ""), "search"),
    ).toThrow("readiness details must be grouped under a target");
  });

  it.each([
    ["status: payload", "duplicated lifecycle status line"],
    ["searchRef=payload", "leaked searchRef detail"],
    ["indexingRef payload", "leaked indexingRef"],
    ["search_ref=payload", "MCP search_ref syntax leaked into CLI output"],
  ])("rejects target-detail diagnostic %s", (diagnostic, message) => {
    const readinessLine =
      "  indexing: code, repository docs; available: n8n.io docs (1,480 pages;";
    const targetDetail = valid.replace(readinessLine, `  ${diagnostic}`);

    expect(() => assertSearchTerminalText(targetDetail, "search")).toThrow(
      message,
    );
  });

  it("ignores formatter-like words and diagnostics in indented hit content", () => {
    const hitText = `Found 1 code result.

[1] npm:express@5.2.1 lib/application.js [repo code]
  Ready: payload text
  Waiting: payload text
  Available but not searched: payload text
  Indexed alternatives: payload text
  Evidence may change.
  Do not repeat this payload.
  Do not poll this payload.
  Next: payload text
  Indexing: payload text
  status: payload text
  searchRef=payload text
  indexingRef payload text
  search_ref=payload text`;

    expect(() => assertSearchTerminalText(hitText, "search")).not.toThrow();
  });

  it("keeps multiline hit-body diagnostics opaque after a blank line", () => {
    const hitText =
      "Found 1 code result.\n\n[1] npm:express@5.2.1 index.js [repo code]\n" +
      "  First summary paragraph.\n\n" +
      "  status: payload text\n" +
      "  searchRef=payload text\n" +
      "  indexingRef payload text\n" +
      "  search_ref=payload text";

    expect(() => assertSearchTerminalText(hitText, "search")).not.toThrow();
  });
});

describe("search footer structure", () => {
  it("rejects a status command without its Follow-up section", () => {
    expect(() =>
      assertSearchTerminalText(
        "No results available yet.\n  githits search-status ref --wait 30000",
        "search",
      ),
    ).toThrow("status action must be in Follow-up");
  });
  it("rejects out-of-order footer sections", () => {
    expect(() =>
      assertSearchTerminalText(
        "Found 1 code result.\n\nMore results:\n  --offset 1\n\nRead:\n  githits read target path",
        "search",
      ),
    ).toThrow("footer sections out of order");
  });
});

describe("CLI transitive vulnerability smoke contract", () => {
  it("accepts positive results and composite MALWARE headlines", () => {
    const output = `Resolved dependencies
2 affected advisory occurrences in 2 dependency packages; 2 resolved package versions checked.
  MALWARE | critical  body-parser@1.19.0  GHSA-malware
  high  debug@2.6.9  [non-affecting]  GHSA-history`;

    expect(() =>
      assertTransitiveVulnerabilityText(output, "positive transitive audit"),
    ).not.toThrow();
  });

  it("accepts the clean zero-result summary", () => {
    const output =
      "Resolved dependencies\nNo affected advisory occurrences found; 2 resolved package versions checked.";

    expect(() =>
      assertTransitiveVulnerabilityText(output, "clean transitive audit"),
    ).not.toThrow();
  });

  it("accepts clean non-affecting and all-scope summaries with wrapping", () => {
    const historical =
      "Resolved dependencies\nNo non-affecting advisory occurrences found; 1 resolved package version checked.";
    const allScope =
      "Resolved dependencies\nNo advisory occurrences found. 2 resolved package\n  versions checked.";

    expect(() =>
      assertTransitiveVulnerabilityText(
        historical,
        "historical transitive audit",
      ),
    ).not.toThrow();
    expect(() =>
      assertTransitiveVulnerabilityText(allScope, "all-scope transitive audit"),
    ).not.toThrow();
  });

  it("rejects an unrecognized advisory summary", () => {
    const output =
      "Resolved dependencies\nNo selected advisory rows; 2 resolved package versions checked.";

    expect(() =>
      assertTransitiveVulnerabilityText(
        output,
        "unrecognized transitive audit",
      ),
    ).toThrow("missing recognized advisory occurrence summary");
  });
});

describe("smoke script options", () => {
  it("example subset defaults to the zero-credit fixture", () => {
    expect(parseCliSmokeArgs(["--case", "get_example"])).toMatchObject({
      caseName: "get_example",
      mode: "unauthenticated",
    });
    expect(
      parseCliSmokeArgs(["--case", "get_example", "--mode", "live"]).mode,
    ).toBe("live");
  });

  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("parses CLI unauthenticated mode and a built target in either order", () => {
    const entry = createEntry("built output/cli.js");

    expect(
      parseCliSmokeArgs(["--mode", "unauthenticated", "--cli-entry", entry]),
    ).toMatchObject({ mode: "unauthenticated", target: { kind: "built" } });
    expect(
      parseCliSmokeArgs(["--cli-entry", entry, "--mode", "unauthenticated"])
        .target.argv,
    ).toEqual(["node", entry]);
  });

  it("supports credential-free descriptor comparison for a native subset", () => {
    const entry = createEntry("dist/cli.js");
    const binary = createEntry("bin/githits");
    expect(
      parseCliSmokeArgs([
        "--mode",
        "unauthenticated",
        "--case",
        "grep",
        "--cli-bin",
        binary,
        "--compare-cli-entry",
        entry,
      ]),
    ).toMatchObject({
      mode: "unauthenticated",
      caseName: "grep",
      target: { kind: "native" },
      compare: { kind: "built" },
    });
  });

  it("rejects unknown and duplicate CLI smoke modes", () => {
    expect(() => parseCliSmokeArgs(["--wat"])).toThrow(
      "Unknown CLI smoke option",
    );
    expect(() =>
      parseCliSmokeArgs(["--mode", "live", "--mode", "unauthenticated"]),
    ).toThrow("--mode may only be specified once");
  });

  it("parses MCP registration mode with a built target", () => {
    const entry = createEntry("dist/cli.js");
    const options = parseMcpSmokeArgs([
      "--mode",
      "registration",
      "--cli-entry",
      entry,
    ]);

    expect(options.mode).toBe("registration");
    expect(toStdioLaunch(options.target, ["mcp", "start"])).toEqual({
      command: "node",
      args: [entry, "mcp", "start"],
    });
    expect(
      toStdioLaunch(options.target, ["mcp", "start", "--experimental-tools"]),
    ).toEqual({
      command: "node",
      args: [entry, "mcp", "start", "--experimental-tools"],
    });
  });

  it("uses an absolute parity script and forwards the absolute built target", () => {
    const entry = createEntry("path with spaces/cli.js");
    const target = parseCliSmokeArgs(["--cli-entry", entry]).target;
    const command = buildMcpParityCommand(target, "pkg_info", {
      target: "npm:express",
    });
    const scriptArgs = command.slice(3);

    expect(command).toEqual([
      "bun",
      "run",
      fileURLToPath(new URL("./mcp-call.ts", import.meta.url)),
      "--cli-entry",
      entry,
      "pkg_info",
      '{"target":"npm:express"}',
    ]);
    const nested = parseMcpCallArgs(scriptArgs);
    expect(toStdioLaunch(nested.target, ["mcp", "start"])).toEqual({
      command: "node",
      args: [entry, "mcp", "start"],
    });
    expect(nested.toolName).toBe("pkg_info");
  });

  it("keeps curated CLI parity fixtures on compact package targets", () => {
    const compactPackageFixtureNames = new Set([
      "list_package",
      "pkg_info",
      "pkg_vulns",
      "pkg_deps",
      "pkg_deps_issues",
    ]);
    const compactPackageFixtures = JSON_PARITY_FIXTURES.filter(({ name }) =>
      compactPackageFixtureNames.has(name),
    );
    expect(
      new Set(compactPackageFixtures.map(({ mcpTool }) => mcpTool)),
    ).toEqual(new Set(["list", "pkg_info", "pkg_vulns", "pkg_deps"]));

    for (const fixture of compactPackageFixtures) {
      expect(typeof fixture.mcpArgs.target, `${fixture.name} target`).toBe(
        "string",
      );
      expect(fixture.mcpArgs, `${fixture.name} registry`).not.toHaveProperty(
        "registry",
      );
      expect(
        fixture.mcpArgs,
        `${fixture.name} package_name`,
      ).not.toHaveProperty("package_name");
      expect(fixture.mcpArgs, `${fixture.name} version`).not.toHaveProperty(
        "version",
      );
    }

    expect(compactPackageFixtures).toEqual([
      {
        name: "pkg_info",
        pinnedTarget: "npm:express@5.2.1",
        cliArgs: ["pkg", "info", "npm:express", "--json"],
        mcpTool: "pkg_info",
        mcpArgs: { target: "npm:express", format: "json" },
      },
      {
        name: "pkg_deps",
        cliArgs: ["pkg", "deps", "npm:express", "--json"],
        mcpTool: "pkg_deps",
        mcpArgs: { target: "npm:express", format: "json" },
      },
      {
        name: "pkg_deps_issues",
        cliArgs: ["pkg", "deps", "npm:express", "--issues", "--json"],
        mcpTool: "pkg_deps",
        mcpArgs: {
          target: "npm:express",
          include_issues: true,
          format: "json",
        },
      },
      {
        name: "pkg_vulns",
        cliArgs: ["pkg", "vulns", "npm:express", "--json"],
        mcpTool: "pkg_vulns",
        mcpArgs: { target: "npm:express", format: "json" },
      },
      {
        name: "list_package",
        cliArgs: [
          "list",
          "npm:express@5.2.1",
          "package.json",
          "--limit",
          "1",
          "--json",
        ],
        mcpTool: "list",
        mcpArgs: {
          target: "npm:express@5.2.1",
          paths: ["package.json"],
          limit: 1,
          format: "json",
        },
      },
    ]);

    expect(
      JSON_PARITY_FIXTURES.find(({ name }) => name === "list_site"),
    ).toEqual({
      name: "list_site",
      cliArgs: [
        "list",
        "site:expressjs.com",
        "en/resources/",
        "--limit",
        "20",
        "--json",
      ],
      mcpTool: "list",
      mcpArgs: {
        target: "site:expressjs.com",
        paths: ["en/resources/"],
        limit: 20,
        format: "json",
      },
    });

    expect(
      JSON_PARITY_FIXTURES.find(({ name }) => name === "pkg_changelog")
        ?.mcpArgs,
    ).toEqual({
      target: "npm:express",
      limit: 1,
      format: "json",
    });
    expect(
      JSON_PARITY_FIXTURES.find(({ name }) => name === "pkg_upgrade_review")
        ?.mcpArgs,
    ).toEqual({
      registry: "npm",
      package_name: "express",
      current_version: "5.0.0",
      target_version: "5.2.1",
      skip_transitive_security: true,
      format: "json",
    });
  });

  it("parses the default mcp-call target with an absolute source CLI entry", () => {
    const options = parseMcpCallArgs(["get_example", '{"query":"go"}']);

    expect(toStdioLaunch(options.target, ["mcp", "start"])).toEqual({
      command: "bun",
      args: [
        "run",
        fileURLToPath(new URL("../src/cli.ts", import.meta.url)),
        "mcp",
        "start",
      ],
    });
    expect(options.args).toEqual({ query: "go" });
  });

  it("rejects invalid mcp-call positional and JSON arguments", () => {
    expect(() => parseMcpCallArgs(["pkg_info"])).toThrow("usage:");
    expect(() => parseMcpCallArgs(["pkg_info", "{}", "extra"])).toThrow(
      "usage:",
    );
    expect(() => parseMcpCallArgs(["pkg_info", "[]"])).toThrow(
      "must be a JSON object",
    );
  });

  function createEntry(relativePath: string): string {
    const dir = mkdtempSync(join(tmpdir(), "githits smoke script "));
    tempDirs.push(dir);
    const entry = resolve(dir, relativePath);
    mkdirSync(dirname(entry), { recursive: true });
    writeFileSync(entry, "export {};\n");
    return entry;
  }
});

describe("CLI root help smoke contract", () => {
  it("keeps the stable command cohort exact", () => {
    expect(EXPECTED_TOP_LEVEL_COMMANDS).toEqual(
      EXPECTED_STABLE_TOP_LEVEL_COMMANDS,
    );
    expect(EXPECTED_STABLE_TOP_LEVEL_COMMANDS).toContain("uninstall");
    expect(EXPECTED_STABLE_TOP_LEVEL_COMMANDS).toContain("research");
    expect(EXPECTED_STABLE_TOP_LEVEL_COMMANDS).toContain("resolve");
  });

  it("retires only docs from the native root command set", () => {
    expect(EXPECTED_STABLE_TOP_LEVEL_COMMANDS).toContain("docs");
    expect(EXPECTED_NATIVE_TOP_LEVEL_COMMANDS).toEqual(
      EXPECTED_STABLE_TOP_LEVEL_COMMANDS.filter((name) => name !== "docs"),
    );
    expect(() =>
      assertRootHelpStructure(
        rootHelpFixture(EXPECTED_STABLE_TOP_LEVEL_COMMANDS),
        EXPECTED_NATIVE_TOP_LEVEL_COMMANDS,
      ),
    ).toThrow("unexpected: docs");
  });

  it("accepts the complete product command set and ignores generated help", () => {
    const help = rootHelpFixture(EXPECTED_TOP_LEVEL_COMMANDS);

    expect(parseRootHelpCommands(help)).toEqual([
      ...EXPECTED_TOP_LEVEL_COMMANDS,
    ]);
    expect(() => assertRootHelpStructure(help)).not.toThrow();
  });

  it("fails when a command disappears even if prose still mentions it", () => {
    const commands = EXPECTED_TOP_LEVEL_COMMANDS.filter(
      (command) => command !== "search",
    );
    const help = `${rootHelpFixture(commands)}\nGetting started: use githits search.`;

    expect(() => assertRootHelpStructure(help)).toThrow("missing: search");
  });

  it("fails when an unexpected product command appears", () => {
    const help = rootHelpFixture([
      ...EXPECTED_TOP_LEVEL_COMMANDS,
      "unexpected-command",
    ]);

    expect(() => assertRootHelpStructure(help)).toThrow(
      "unexpected: unexpected-command",
    );
  });

  function rootHelpFixture(commands: readonly string[]): string {
    const rows = commands.map(
      (command) => `  ${command} [options]  ${command} description`,
    );
    return [
      "Usage: githits [options] [command]",
      "",
      "Commands:",
      ...rows,
      "  help [command]  display help for command",
      "",
      "Examples:",
      "  githits example express",
    ].join("\n");
  }
});

describe("MCP smoke cohorts", () => {
  it("keeps research in the stable MCP inventory without its alias", () => {
    expect(EXPECTED_MCP_TOOLS).toContain("research");
    expect(EXPECTED_MCP_TOOLS).not.toContain("ask");
  });

  it("pins every stable cohort to an explicit disabled experimental config", () => {
    expect(STABLE_MCP_SMOKE_CONFIG).toBe("[experimental]\ntools = false\n");
  });
});

describe("resolve smoke guidance", () => {
  const cliMixed = `Targets:
  1. npm:express [exact] · package
     Related targets:
       npm:express-lookalike · related package
         Warning: Malicious content affects the latest version. Do not use this target.

Next: githits search '<query>' --in 'npm:express'
`;
  const mcpMixed = `Best match: npm:express [exact; package].
Targets:
  1. npm:express [exact; package]
     Related targets:
       npm:express-lookalike [related; package]
         Warning: Malicious content affects the latest version. Do not use this target.
Next: pass the returned target "npm:express" to the next MCP tool.
`;

  it("allows a verified best action when only an alternative is warned", () => {
    expect(() => assertCliResolveText(cliMixed)).not.toThrow();
    expect(() => assertMcpResolveText(mcpMixed)).not.toThrow();
  });

  it("accepts a warning-free direct best nested under Related targets", () => {
    const nestedBest = `Targets:
  1. npm:project [exact] · package
     Related targets:
       github:owner/project [high] · repository

Next: githits search '<query>' --in 'github:owner/project'
`;

    expect(() => assertCliResolveText(nestedBest)).not.toThrow();
    expect(() =>
      assertCliResolveText(
        nestedBest.replace(
          "       github:owner/project [high] · repository\n",
          "       github:owner/project [high] · repository\n         Warning: Malicious content affects this target.\n",
        ),
      ),
    ).toThrow("without a warning");

    const nestedMcpBest = `Best match: github:owner/project [high; repository].
Targets:
  1. npm:express [exact; package]
     Related targets:
       github:owner/project [high; repository]
Next: pass the returned target "github:owner/project" to the next MCP tool.
`;
    expect(() => assertMcpResolveText(nestedMcpBest)).not.toThrow();

    const relatedCliAction = nestedBest.replace(
      "github:owner/project [high] · repository",
      "github:owner/project · related repository",
    );
    expect(() => assertCliResolveText(relatedCliAction)).toThrow(
      "without a warning",
    );

    const relatedMcpAction = nestedMcpBest.replace(
      "       github:owner/project [high; repository]",
      "       github:owner/project [related; repository]",
    );
    expect(() => assertMcpResolveText(relatedMcpAction)).toThrow(
      "listed direct candidate without a warning",
    );

    const relatedCliLead = relatedCliAction
      .replace(
        "  1. npm:project [exact] · package",
        "  1. github:owner/project · related repository",
      )
      .replace(
        "\n     Related targets:\n       github:owner/project · related repository",
        "",
      );
    expect(() => assertCliResolveText(relatedCliLead)).toThrow(
      "listed direct candidate without a warning",
    );

    const relatedMcpLead = relatedMcpAction
      .replace(
        "  1. npm:express [exact; package]",
        "  1. github:owner/project [related; repository]\n  2. npm:express [exact; package]",
      )
      .replace(
        "\n     Related targets:\n       github:owner/project [related; repository]",
        "",
      );
    expect(() => assertMcpResolveText(relatedMcpLead)).toThrow(
      "listed direct candidate without a warning",
    );
  });

  it("accepts a warning-only blocked result with no normal action", () => {
    const cliBlocked = cliMixed.replace(/\nNext: githits search[^\n]+\n/, "\n");
    const mcpBlocked = mcpMixed.replace(
      /Next: pass the returned target[^\n]+\n/,
      "",
    );

    expect(() => assertCliResolveText(cliBlocked)).not.toThrow();
    expect(() => assertMcpResolveText(mcpBlocked)).not.toThrow();
  });

  it("requires explicit-choice guidance for unconfirmed targets", () => {
    const cli = `Targets:\n  1. npm:express [medium] · package\n\nNext: narrow the name or filters, or explicitly choose a candidate before running githits search '<query>' --in '<target>'\n`;
    const mcp = `Targets:\n  1. npm:express [medium; package]\nNext: narrow the name or filters, or explicitly choose a candidate; never auto-select the best match.\n`;

    expect(() => assertCliResolveText(cli)).not.toThrow();
    expect(() => assertMcpResolveText(mcp)).not.toThrow();
    expect(() =>
      assertCliResolveText(
        cli.replace("explicitly choose a candidate", "choose a candidate"),
      ),
    ).toThrow("require an explicit choice");
    expect(() =>
      assertMcpResolveText(
        mcp.replace("never auto-select the best match", "choose one"),
      ),
    ).toThrow("require an explicit choice");
    expect(() =>
      assertMcpResolveText(
        mcp.replace("explicitly choose a candidate", "continue"),
      ),
    ).toThrow("require an explicit choice");
  });

  it("requires explicit choice and no automatic selection for ambiguity", () => {
    const text =
      "Ambiguous: low confidence.\nTargets:\n  1. npm:express [low; package]\nNext: narrow the name or filters, or explicitly choose a candidate; pass its exact returned target to the next MCP tool, never auto-select.\n";
    expect(() => assertMcpResolveText(text)).not.toThrow();
    expect(() =>
      assertMcpResolveText(text.replace("never auto-select", "continue")),
    ).toThrow("require an explicit choice");
    expect(() =>
      assertMcpResolveText(
        text.replace("explicitly choose a candidate", "continue"),
      ),
    ).toThrow("require an explicit choice");
  });

  it("rejects a direct action for the warned candidate", () => {
    const cliWarnedBest = cliMixed.replace(
      "  1. npm:express [exact] · package\n",
      "  1. npm:express [exact] · package\n     Warning: Malicious content affects the latest version. Do not use this target.\n",
    );
    const mcpWarnedBest = mcpMixed.replace(
      "  1. npm:express [exact; package]\n",
      "  1. npm:express [exact; package]\n     Warning: Malicious content affects the latest version. Do not use this target.\n",
    );

    expect(() => assertCliResolveText(cliWarnedBest)).toThrow(
      "without a warning",
    );
    expect(() => assertMcpResolveText(mcpWarnedBest)).toThrow(
      "without a warning",
    );
  });

  it("rejects aggregate restrictions and ambiguous actions with warnings", () => {
    const aggregate =
      "Warning: Some candidates are not actionable. Narrow the result before continuing.\n";
    expect(() => assertCliResolveText(`${cliMixed}${aggregate}`)).toThrow(
      "without a warning",
    );
    expect(() => assertMcpResolveText(`${mcpMixed}${aggregate}`)).toThrow(
      "without a warning",
    );

    const cliAmbiguous = `${cliMixed.replace(
      /\nNext: githits search[^\n]+\n/,
      "\n",
    )}Next after choosing: githits search '<query>' --in '<target>'\n`;
    expect(() => assertCliResolveText(cliAmbiguous)).toThrow(
      "omit the normal next action",
    );
  });
});

describe("CLI live smoke cohort reporting", () => {
  it("reports the stable live outcome after experimental registration checks", () => {
    expect(formatCliLiveCohortSummary("passed")).toContain(
      "stable live cohort passed",
    );
    expect(formatCliLiveCohortSummary("skipped")).toContain(
      "CLI smoke skipped",
    );
    expect(formatCliLiveCohortSummary("skipped")).not.toContain(
      "CLI smoke passed",
    );
  });
});

it("keeps cargo metadata parity smoke on the client-normalized path", () => {
  expect(
    JSON_PARITY_FIXTURES.find(({ name }) => name === "pkg_info_cargo"),
  ).toEqual({
    name: "pkg_info_cargo",
    pinnedTarget: "cargo:serde@1.0.228",
    cliArgs: ["pkg", "info", "cargo:serde", "--json"],
    mcpTool: "pkg_info",
    mcpArgs: { target: "cargo:serde", format: "json" },
  });
});

it("selects the grep smoke subset and reports gaps without hiding mismatches", () => {
  expect(parseCliSmokeArgs(["--case", "grep"]).caseName).toBe("grep");
  expect(parseMcpSmokeArgs(["--case", "grep"]).caseName).toBe("grep");
  const expected = {
    hits: [{ line: 12 }],
    nextCursor: "first",
    targetResolutions: [],
    indexingEstimates: [],
    pathWarnings: ["diagnosed path"],
  };
  expect(
    compareGrepJson({ hits: [{ line: 13 }], nextCursor: "other" }, expected),
  ).toEqual({
    known: [],
    unexpected: [
      "hits.0.line",
      "nextCursor",
      "targetResolutions",
      "indexingEstimates",
      "pathWarnings",
    ],
  });
  expect(compareGrepJson({ ...expected, pathWarnings: [] }, expected)).toEqual({
    known: [],
    unexpected: ["pathWarnings"],
  });
});

it("requires read commit dates and indexing evidence", () => {
  expect(parseCliSmokeArgs(["--case", "read"]).caseName).toBe("read");
  expect(parseMcpSmokeArgs(["--case", "read"]).caseName).toBe("read");
  const expected = {
    content: "same",
    indexingEstimates: [],
    targetResolution: {
      served: { commitSha: "abc", committedAt: "2026-03-19T00:00:00Z" },
    },
  };
  expect(
    compareReadJson(
      {
        content: "other",
        targetResolution: { served: { commitSha: "abc" } },
      },
      expected,
    ),
  ).toEqual({
    known: [],
    unexpected: [
      "content",
      "indexingEstimates",
      "targetResolution.served.committedAt",
    ],
  });
  expect(compareReadJson(expected, expected)).toEqual({
    known: [],
    unexpected: [],
  });
  const header = "read | README.md\nSources:\n  - github:example/read@abc";
  expect(compareReadText(header, header + " (committed 2026-03-19)")).toEqual({
    known: [],
    unexpected: ["read text"],
  });
  expect(
    compareReadText(
      header + " (committed 2026-03-18)",
      header + " (committed 2026-03-19)",
    ),
  ).toEqual({
    known: [],
    unexpected: ["read text"],
  });
});

it("requires read suggestions and explanations alongside candidates", () => {
  const expected = {
    status: "NOT_FOUND",
    candidates: [],
    suggestions: [],
    message: "No declaration was found.",
  };
  expect(
    compareReadJson({ status: "NOT_FOUND", candidates: [] }, expected),
  ).toEqual({ known: [], unexpected: ["suggestions", "message"] });
  expect(
    compareReadJson(
      { status: "NOT_FOUND", candidates: [] },
      {
        ...expected,
        candidates: [{ name: "candidate" }],
      },
    ),
  ).toEqual({
    known: [],
    unexpected: ["candidates", "suggestions", "message"],
  });
});

it("accepts only unused read IDs and advice matching the returned choices", () => {
  const details = {
    availableVersions: [{ ref: "main" }],
    hint: "Target the repository at an indexed ref for immediate results.",
    indexingEstimate: { upperSeconds: 12 },
  };
  const actual = { code: "INDEXING", details };
  const reference = {
    code: "INDEXING",
    details: { ...details, indexingRef: "unused", hint: "Use an indexed ref." },
  };
  expect(compareReadJson(actual, reference)).toEqual({
    known: ["details.indexingRef", "details.hint (native wording)"],
    unexpected: [],
  });
  expect(
    compareReadJson(
      {
        code: "INDEXING",
        details: { ...details, hint: "wrong", indexingEstimate: {} },
      },
      reference,
    ).unexpected,
  ).toEqual(["details.hint", "details.indexingEstimate.upperSeconds"]);
  expect(
    compareReadJson(
      { candidates: [], suggestions: [{ name: "abc" }] },
      { candidates: [], suggestions: [{ name: "abd", localId: "unused" }] },
    ),
  ).toEqual({
    known: ["suggestions.0.localId"],
    unexpected: ["suggestions.0.name"],
  });
});

it("detects absent list evidence and changed cursors", () => {
  expect(parseCliSmokeArgs(["--case", "list"]).caseName).toBe("list");
  const expected = {
    nextCursor: "opaque",
    hint: "source-authored guidance",
    indexingEstimates: [{ kind: "source" }],
    targetResolution: {
      served: { commitSha: "abc", committedAt: "2026-03-19T00:00:00Z" },
    },
  };
  expect(
    compareListJson(
      {
        nextCursor: "wrong",
        targetResolution: { served: { commitSha: "abc" } },
      },
      expected,
    ),
  ).toEqual({
    known: [],
    unexpected: [
      "nextCursor",
      "hint",
      "indexingEstimates",
      "targetResolution.served.committedAt",
    ],
  });
  expect(compareListJson({ ...expected, hint: "other" }, expected)).toEqual({
    known: [],
    unexpected: ["hint"],
  });
  expect(compareListJson(expected, expected)).toEqual({
    known: [],
    unexpected: [],
  });
});

it("reports missing search facts and still detects changed evidence and refs", () => {
  expect(parseCliSmokeArgs(["--case", "search"]).caseName).toBe("search");
  const expected = {
    searchRef: "retained-ref",
    progress: { elapsedMs: 43, indexingEstimates: [{ kind: "REPOSITORY" }] },
    result: { results: [{ title: "Router", followUp: "read target=fixture" }] },
  };
  const actual = {
    searchRef: "wrong-ref",
    progress: { elapsedMs: 39 },
    result: { results: [{ title: "Wrong" }] },
  };
  expect(compareSearchJson(actual, expected, true)).toEqual({
    known: [],
    unexpected: [
      "searchRef",
      "progress.indexingEstimates",
      "result.results.0.title",
      "result.results.0.followUp",
    ],
  });
  expect(compareSearchJson(expected, expected)).toEqual({
    known: [],
    unexpected: [],
  });
});

it("reports source-only search text gaps without hiding changed hit coordinates", () => {
  const baseline = [
    "Found 1 code result.",
    "Sources:\n  - github:example/project@d591bfa0 (committed 2026-03-19)",
    "[1] npm:example@1 lib/router.js:9-11 [repo code]\n  - function router | lines 2-15\n>  9 | return router()",
    "Read:\n  githits read 'npm:example@1' 'lib/router.js' --lines 2-15",
    "More results:\n  Continue with:\n  --offset 3",
  ].join("\n\n");
  const native = [
    "Found 1 code result.",
    "Sources:\n  - github:example/project@d591bfa0",
    "[1] npm:example@1 lib/router.js:9-11 [repo code] - router",
    "More results:\n  Continue with:\n  --offset 3",
  ].join("\n\n");
  expect(compareSearchText(native, baseline)).toEqual({
    known: [],
    unexpected: ["search text"],
  });
  expect(
    compareSearchText(native.replace(":9-11", ":10-11"), baseline).unexpected,
  ).toEqual(["search text"]);
  expect(
    compareSearchText(native.replace("--offset 3", "--offset 5"), baseline)
      .unexpected,
  ).toEqual(["search text"]);
  expect(compareSearchText(baseline, baseline)).toEqual({
    known: [],
    unexpected: [],
  });
});

it("reports only estimate-driven wait drift for the same search action", () => {
  const next = 'search_status search_ref="open-search" wait_timeout_ms=';
  const actual = {
    searchRef: "open-search",
    progress: { next: `${next}30000` },
  };
  const expected = {
    searchRef: "open-search",
    progress: {
      next: `${next}50000`,
      indexingEstimates: [{ estimate: { upperSeconds: 35 } }],
    },
  };
  expect(compareSearchJson(actual, expected, true)).toEqual({
    known: [],
    unexpected: ["progress.next", "progress.indexingEstimates"],
  });
  actual.progress.next = actual.progress.next.replace(
    "open-search",
    "other-search",
  );
  expect(compareSearchJson(actual, expected, true).unexpected).toEqual([
    "progress.next",
    "progress.indexingEstimates",
  ]);
});

it("isolates missing REST sample fields while preserving the negative decision", () => {
  const base = "No known advisories affect this version.";
  const caveat = "Source coverage and feed freshness unavailable.";
  const native = [base, caveat].join("\n");
  const reference = [
    base,
    "Non-affecting examples:",
    "  GHSA-example [1] | Source-reported fixes: 1.0.0",
    "Publishers in sample: OSV",
    "Latest advisory edit: 2026-03-01",
    caveat,
    "",
    "Advisory sources",
    "  [1] a source",
  ].join("\n");
  expect(compareVulnerabilityText(native, reference)).toEqual({
    known: [
      "excluded advisory sample",
      "advisory publications",
      "latest advisory edit",
    ],
    unexpected: [],
  });
  const incomplete = "No advisories are confirmed to affect this version.";
  expect(
    compareVulnerabilityText(
      native.replace(base, incomplete),
      reference.replace(base, incomplete),
    ).unexpected,
  ).toEqual([]);
  expect(
    compareVulnerabilityText(native, `${reference}\n  [2] unrelated source`)
      .unexpected,
  ).toEqual(["terminal text"]);
  expect(compareVulnerabilityText(base, reference).unexpected).toEqual([
    "terminal text",
  ]);
});

it("compares wrapped exclusion samples with or without publisher metadata", () => {
  const base = "No known advisories affect this version.";
  const caveat = "Source coverage and feed freshness unavailable.";
  const native = [base, caveat].join("\n");
  for (const sample of [
    "Non-affecting example: GHSA-example\nhttps://github.com/advisories/GHSA-example",
    "Non-affecting example: GHSA-example\n(GitHub)\nSource-reported fix: 2.0.0\nhttps://example.org/a\nPublishers of non-affecting examples: CVE List,\nGitHub",
    "Non-affecting examples:\n  GHSA-example\nPublishers of non-affecting examples: CVE List,\nGitHub",
  ]) {
    const reference = [base, sample, caveat].join("\n");
    expect(compareVulnerabilityText(native, reference)).toEqual({
      known: ["excluded advisory sample"],
      unexpected: [],
    });
    expect(compareVulnerabilityText(base, reference).unexpected).toEqual([
      "terminal text",
    ]);
  }
});

it("rejects a generic record locator in place of a project publication", () => {
  const id = "GHSA-example";
  const reference = {
    advisories: [
      {
        id,
        sourcePublisher: "GITHUB_PROJECT",
        advisoryUrl:
          "https://github.com/example/repo/security/advisories/GHSA-example",
      },
    ],
  };
  const native = {
    advisories: [
      { id, advisoryUrl: "https://github.com/advisories/GHSA-example" },
    ],
  };
  expect(compareVulnerabilityJson(native, reference).unexpected).toEqual([
    "advisories.0.sourcePublisher",
    "advisories.0.advisoryUrl",
  ]);
  Object.assign(native.advisories[0]!, { sourcePublisher: "GITHUB_PROJECT" });
  expect(compareVulnerabilityJson(native, reference).unexpected).toEqual([
    "advisories.0.advisoryUrl",
  ]);
});

it("requires inline publisher links and exact ranges", () => {
  const native =
    "    matched  >=1\n\ngithits pkg upgrade-review 'npm:p@1' --to TARGET";
  const reference =
    "    matched  >=1\n    GITHUB_PROJECT\n      https://example.org/advisory\n\nUse --details for full advisory texts.\ngithits pkg upgrade-review 'npm:p@1' --to TARGET";
  expect(compareVulnerabilityText(native, reference).unexpected).toEqual([
    "terminal text",
  ]);
  expect(
    compareVulnerabilityText(reference.replace(">=1", ">=2"), reference)
      .unexpected,
  ).toEqual(["terminal text"]);
});

it("requires compact and detailed source checks in both reports", () => {
  for (const checks of [
    "Advisory sources: records found in OSV, CVE List and OSV repository data; no\n  records in GitHub project advisories (project not tracked).",
    "OSV: no records; last updated 2026-12-01 10:15Z",
  ]) {
    expect(
      comparePkgInfoText("Overview", `Overview\n\n${checks}`).unexpected,
    ).toEqual(["terminal text"]);
    expect(
      compareVulnerabilityText(
        "No known advisories affect this version.",
        `No known advisories affect this version.\n${checks}`,
      ).unexpected,
    ).toEqual(["terminal text"]);
  }
  expect(
    compareVulnerabilityJson(
      { summary: { total: 0 } },
      {
        summary: {
          total: 0,
          corpusChecks: { OSV_PACKAGES: { state: "EMPTY" } },
        },
      },
    ).unexpected,
  ).toEqual(["summary.corpusChecks"]);
});

it("requires related publication links and publishers", () => {
  const id = "CVE-2022-24999";
  const related = (url: string, publisher?: string) => ({
    related: {
      advisories: [
        {
          id,
          advisoryUrl: url,
          ...(publisher ? { sourcePublisher: publisher } : {}),
        },
      ],
    },
  });
  const reference = related(
    "https://nvd.nist.gov/vuln/detail/CVE-2022-24999",
    "OSV",
  );
  expect(
    compareVulnerabilityJson(
      related("https://www.cve.org/CVERecord?id=CVE-2022-24999"),
      reference,
    ).unexpected,
  ).toEqual([
    "related.advisories.0.advisoryUrl",
    "related.advisories.0.sourcePublisher",
  ]);
  expect(
    compareVulnerabilityJson(
      related("https://example.org/wrong", "OSV"),
      reference,
    ).unexpected,
  ).toEqual(["related.advisories.0.advisoryUrl"]);
});

it("accepts only removal of the repeated empty site heading before search hits", () => {
  const sources =
    "Found 1 result.\n\nSources:\n  - site:docs.example.com (144 pages, partial)";
  const hit = "\n\n[1] https://docs.example.com/guide";
  const label = "\n\n- https://docs.example.com";
  const bare = sources.replace(" (144 pages, partial)", "");
  expect(compareSearchText(bare + hit, bare + label + hit).unexpected).toEqual(
    [],
  );
  const native = sources + hit;
  const baseline = sources + label + hit;
  expect(compareSearchText(native, baseline)).toEqual({
    known: ["duplicate site URL without details"],
    unexpected: [],
  });
  for (const other of [
    sources + label + "\n  indexing" + hit,
    sources + label + ".org" + hit,
    baseline + " changed",
  ]) {
    expect(compareSearchText(native, other).unexpected).toEqual([
      "search text",
    ]);
  }
});

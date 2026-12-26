import { describe, expect, it } from "bun:test";
import type {
  VulnerabilityClaim,
  VulnerabilityFindingAnalysis,
} from "@githits/core-internal";
import {
  findingAnalysisLines,
  findingAnalysisRows,
  normaliseFindingAnalysis,
} from "./finding-analysis.js";

const TAR_SOURCE = "64728e88cb5805faa78264204d520eb741ce4b6f";
const RULED_OUT = "5330eb04bc43014f216e5c271b40d5c00d45224d";
const GHSA_URL =
  "https://github.com/isaacs/node-tar/security/advisories/GHSA-29xp-372q-xqph";
const CONVERSION_URL =
  "https://storage.googleapis.com/cve-osv-conversion/osv-output/CVE-2025-64118.json";
const COMMIT_URL = `https://github.com/isaacs/node-tar/commit/${RULED_OUT}`;
const PULL_URL = "https://github.com/isaacs/node-tar/pull/446";

function claim(overrides: Partial<VulnerabilityClaim>): VulnerabilityClaim {
  return {
    id: "c",
    sourcePublisher: "OSV",
    sourceId: "GHSA-29xp-372q-xqph",
    sourceUrl: GHSA_URL,
    origin: "PUBLISHED",
    kind: "AFFECTED_VERSIONS",
    statement: "Affects versions >=7.5.1 <7.5.2.",
    versionRange: null,
    commitSha: null,
    commitUrl: null,
    implies: "AFFECTED",
    fixCheck: null,
    containedInSource: null,
    containedCommitSha: null,
    containedCommitUrl: null,
    backportUrl: null,
    ...overrides,
  };
}

/** npm tar 7.5.1 on dev: a converted CVE names a commit already in 7.5.1 as its fix. */
function tarAnalysis(): VulnerabilityFindingAnalysis {
  const range = claim({ id: "c1", versionRange: ">=7.5.1 <7.5.2" });
  const github = claim({
    id: "c0",
    sourcePublisher: "GITHUB_PROJECT",
    statement: "Affects versions =7.5.1.",
    versionRange: "=7.5.1",
  });
  const converted = claim({
    id: "c3",
    sourceId: "CVE-2025-64118",
    sourceUrl: CONVERSION_URL,
    origin: "DERIVED",
    kind: "FIX_COMMIT",
    statement: "Names commit 5330eb04 as a fix.",
    commitSha: RULED_OUT,
    commitUrl: COMMIT_URL,
    implies: "NON_AFFECTING",
    fixCheck: "RULED_OUT",
    containedInSource: true,
    containedCommitSha: RULED_OUT,
    containedCommitUrl: COMMIT_URL,
  });
  return {
    packageVersion: "7.5.1",
    sourceCommitSha: TAR_SOURCE,
    sourceCommitUrl: `https://github.com/isaacs/node-tar/commit/${TAR_SOURCE}`,
    conclusion: "AFFECTED",
    reasonCode: "LINKED_COMMIT_IS_NOT_THE_FIX",
    reason:
      "Package version 7.5.1 at source commit 64728e88 is affected. Commit 5330eb04 named as a fix by OSV's conversion of CVE-2025-64118 was already in the last affected package version 7.5.1.",
    claims: [github, range, converted],
    conflicts: [
      {
        kind: "RANGE_AND_COMMIT_DISAGREE",
        claims: [range, converted],
        decidedByClaimId: "c1",
        reason:
          "The link was already in the last affected package version 7.5.1.",
      },
    ],
    openChecks: [
      {
        code: "PULL_NOT_MERGED",
        referenceUrl: PULL_URL,
        sourceId: "CVE-2025-64118",
        sourcePublisher: "OSV",
        linkedCommitSha: null,
        retryAt: null,
        sources: [
          { sourceId: "CVE-2025-64118", sourcePublisher: "OSV" },
          { sourceId: "GHSA-29xp-372q-xqph", sourcePublisher: "OSV" },
        ],
      },
    ],
  };
}

const BACKPORT = "a".repeat(40);
const PICKED = "b".repeat(40);

/** A verified backport settles a disagreement between two publishers. */
function containedFixAnalysis(): VulnerabilityFindingAnalysis {
  const psf = claim({
    id: "p1",
    sourcePublisher: "PSF",
    sourceId: "PSF-2026-1",
    sourceUrl: "https://example.test/psf/PSF-2026-1",
    statement: "Affects versions <3.14.12.",
    versionRange: "<3.14.12",
  });
  const fix = claim({
    id: "p2",
    sourcePublisher: "OSV",
    sourceId: "CVE-2026-8328",
    sourceUrl: "https://example.test/osv/CVE-2026-8328",
    kind: "FIX_COMMIT",
    statement: "Names commit aaaaaaaa as a fix.",
    commitSha: BACKPORT,
    commitUrl: `https://example.test/commit/${BACKPORT}`,
    implies: "NON_AFFECTING",
    fixCheck: "CONSISTENT",
    containedInSource: true,
    containedCommitSha: PICKED,
    containedCommitUrl: `https://example.test/commit/${PICKED}`,
    backportUrl: "https://example.test/pull/9",
  });
  return {
    packageVersion: "3.14.11",
    sourceCommitSha: "c".repeat(40),
    conclusion: "NOT_AFFECTED",
    reasonCode: "FIX_COMMIT_CONTAINED",
    reason:
      "Package version 3.14.11 at source commit cccccccc is not affected. Fix commit aaaaaaaa from CVE-2026-8328 is in it as cherry-pick bbbbbbbb.",
    claims: [psf, fix],
    conflicts: [
      {
        kind: "RANGE_AND_COMMIT_DISAGREE",
        claims: [psf, fix],
        decidedByClaimId: "p2",
        reason:
          "A verified backport of the fix commit is in the source commit.",
      },
    ],
    openChecks: [],
  };
}

const text = (rows: ReturnType<typeof findingAnalysisRows>): string =>
  rows
    .flatMap((row) => [
      `${row.label}: ${row.text}`,
      ...row.urls,
      ...(row.items ?? []).flatMap((item) => [`- ${item.text}`, ...item.urls]),
    ])
    .join("\n");

describe("findingAnalysisRows compact", () => {
  it("prints nothing when a linked commit was ruled out as the fix", () => {
    expect(
      findingAnalysisRows(
        { ...tarAnalysis(), openChecks: [] },
        { verbose: false },
      ),
    ).toEqual([]);
  });

  it("prints nothing for agreeing sources or partial containment", () => {
    const agree: VulnerabilityFindingAnalysis = {
      ...tarAnalysis(),
      reasonCode: "SOURCES_AGREE",
      reason: "Package version 7.5.1 is affected.",
      conflicts: [],
      openChecks: [],
    };
    expect(findingAnalysisRows(agree, { verbose: false })).toEqual([]);
    expect(
      findingAnalysisRows(
        { ...agree, reasonCode: "FIX_PARTLY_CONTAINED" },
        { verbose: false },
      ),
    ).toEqual([]);
    expect(findingAnalysisRows(null, { verbose: false })).toEqual([]);
  });

  it("summarises the checks the backend says can change the result", () => {
    const checks: VulnerabilityFindingAnalysis = {
      ...tarAnalysis(),
      reasonCode: "SOURCES_AGREE",
      reason: "Package version 7.5.1 is affected.",
      conflicts: [],
      openChecks: [
        { code: "FIRST_RELEASE", linkedCommitSha: RULED_OUT },
        { code: "BACKPORT_PENDING", retryAt: "2026-12-23T00:00:00Z" },
      ],
    };
    expect(text(findingAnalysisRows(checks, { verbose: false }))).toBe(
      "check: Still checking whether package version 7.5.1 at source commit 64728e88 contains a linked change. Read again after 2026-12-23T00:00:00Z. 1 more linked change needs a manual check. Verbose output lists the checks.",
    );
    expect(
      text(
        findingAnalysisRows(
          { ...checks, openChecks: checks.openChecks.slice(0, 1) },
          { verbose: false },
        ),
      ),
    ).toBe(
      "check: Not verified whether package version 7.5.1 at source commit 64728e88 contains a linked change. Verbose output lists the checks.",
    );
  });

  it("describes an unmerged pull request on its own, never as a manual check", () => {
    const base: VulnerabilityFindingAnalysis = {
      ...tarAnalysis(),
      reasonCode: "SOURCES_AGREE",
      reason: "Package version 7.5.1 is affected.",
      conflicts: [],
      openChecks: [{ code: "PULL_NOT_MERGED", referenceUrl: PULL_URL }],
    };
    const unmerged =
      "A linked pull request was closed without merging and no replacement change has been found; the fix may have landed another way.";
    expect(text(findingAnalysisRows(base, { verbose: false }))).toBe(
      `check: ${unmerged} Verbose output lists the checks.`,
    );
    const mixed = {
      ...base,
      openChecks: [
        { code: "PULL_NOT_MERGED", referenceUrl: PULL_URL },
        { code: "PULL_NOT_MERGED", referenceUrl: `${PULL_URL}0` },
        { code: "MERGE_UNVERIFIED" },
        { code: "CHECK_NOT_REQUESTED" },
      ],
    };
    expect(text(findingAnalysisRows(mixed, { verbose: false }))).toBe(
      "check: Not verified whether package version 7.5.1 at source commit 64728e88 contains a linked change. 1 more linked change was not checked; request this package version on its own to start the check. 2 linked pull requests were closed without merging and no replacement change has been found; the fix may have landed another way. Verbose output lists the checks.",
    );
    expect(
      text(
        findingAnalysisRows(
          {
            ...base,
            openChecks: [
              { code: "ANCESTRY_PENDING", retryAt: "2026-12-23T00:00:00Z" },
              { code: "PULL_NOT_MERGED", referenceUrl: PULL_URL },
            ],
          },
          { verbose: false },
        ),
      ),
    ).toBe(
      `check: Still checking whether package version 7.5.1 at source commit 64728e88 contains a linked change. Read again after 2026-12-23T00:00:00Z. ${unmerged} Verbose output lists the checks.`,
    );
  });

  it("names both sources and the decider when a contained fix settles the result", () => {
    const rendered = text(
      findingAnalysisRows(containedFixAnalysis(), { verbose: false }),
    );
    expect(rendered).toBe(
      [
        "analysis: Package version 3.14.11 at source commit cccccccc is not affected. Fix commit aaaaaaaa from CVE-2026-8328 is in it as cherry-pick bbbbbbbb.",
        "conflict: PSF-2026-1 (PSF) says affected; CVE-2026-8328 (OSV) says not affected [decided]. A verified backport of the fix commit is in the source commit.",
      ].join("\n"),
    );
    expect(rendered).not.toContain("https://");
  });

  it("hides a conflict reason the finding's reason already contains", () => {
    const base = containedFixAnalysis();
    const repeated =
      "Fix commit aaaaaaaa from CVE-2026-8328 is in it as cherry-pick bbbbbbbb";
    const withReason = (
      decidedByClaimId: string | null,
      reason: string,
    ): VulnerabilityFindingAnalysis => ({
      ...base,
      openChecks: [],
      conflicts: [{ ...base.conflicts[0]!, decidedByClaimId, reason }],
    });
    const decided = base.conflicts[0]!.decidedByClaimId!;
    // Compared as a normalised sentence: trimmed, with a final period.
    expect(
      text(
        findingAnalysisRows(withReason(decided, `  ${repeated} `), {
          verbose: false,
        }),
      ).split("\n")[1],
    ).toBe(
      "conflict: PSF-2026-1 (PSF) says affected; CVE-2026-8328 (OSV) says not affected [decided].",
    );
    expect(
      text(
        findingAnalysisRows(
          { ...withReason(null, `${repeated}.`), conclusion: "UNRESOLVED" },
          { verbose: false },
        ),
      ),
    ).toEndWith("Not settled.");
    const verbose = findingAnalysisRows(withReason(decided, repeated), {
      verbose: true,
    });
    expect(verbose.find((row) => row.label === "conflict")?.text).toBe("");
    const lines = findingAnalysisLines(
      verbose,
      (label) => `    ${label.padEnd(12)} `,
      72,
    );
    expect(lines).toContain("    conflict");
    expect(lines.every((line) => line === line.trimEnd())).toBe(true);
    expect(
      findingAnalysisRows(
        { ...withReason(null, repeated), conclusion: "UNRESOLVED" },
        { verbose: true },
      ).find((row) => row.label === "conflict")?.text,
    ).toBe("Not settled.");
  });

  it("hides a repeated clause that the finding's reason continues", () => {
    const base = { ...containedFixAnalysis(), openChecks: [] };
    const analysis: VulnerabilityFindingAnalysis = {
      ...base,
      reason:
        "OSV lists 3.3.18 as patched. GitHits follows the patch and reports 3.3.18 as not affected.",
      conflicts: [
        { ...base.conflicts[0]!, reason: "GitHits follows the patch." },
      ],
    };
    expect(text(findingAnalysisRows(analysis, { verbose: false }))).not.toMatch(
      /\[decided\]\. GitHits/,
    );
    // Only whole words count: a reason is not hidden inside a longer word.
    const partial = {
      ...analysis,
      conflicts: [
        { ...base.conflicts[0]!, reason: "GitHits follows the pat." },
      ],
    };
    expect(text(findingAnalysisRows(partial, { verbose: false }))).toEndWith(
      "GitHits follows the pat.",
    );
  });

  it("keeps a conflict reason the finding's reason does not contain", () => {
    const analysis = { ...containedFixAnalysis(), openChecks: [] };
    const distinct =
      "A verified backport of the fix commit is in the source commit.";
    expect(
      text(findingAnalysisRows(analysis, { verbose: false })).split("\n")[1],
    ).toEndWith(distinct);
    expect(
      findingAnalysisRows(analysis, { verbose: true }).find(
        (row) => row.label === "conflict",
      )?.text,
    ).toBe(distinct);
  });

  it("shows an unresolved conflict with the checks that could settle it", () => {
    const base = containedFixAnalysis();
    const unresolved: VulnerabilityFindingAnalysis = {
      ...base,
      conclusion: "UNRESOLVED",
      reasonCode: "SOURCES_DISAGREE",
      reason:
        "Package version 3.14.11 at source commit cccccccc is unresolved. PSF-2026-1 and CVE-2026-8328 disagree.",
      conflicts: [
        {
          ...base.conflicts[0]!,
          claims: [
            base.conflicts[0]!.claims[0]!,
            {
              ...base.conflicts[0]!.claims[1]!,
              origin: "DERIVED",
              fixCheck: "UNVERIFIED",
              containedInSource: null,
            },
          ],
          decidedByClaimId: null,
          reason: "The evidence does not settle which source applies.",
        },
      ],
      openChecks: [
        { code: "BACKPORT_PENDING", retryAt: "2026-12-23T10:00:00Z" },
        { code: "ANCESTRY_PENDING", retryAt: "2026-12-23T12:00:00Z" },
        { code: "PULL_NOT_MERGED", referenceUrl: PULL_URL },
      ],
    };
    expect(
      text(findingAnalysisRows(unresolved, { verbose: false })).split("\n"),
    ).toEqual([
      "analysis: Package version 3.14.11 at source commit cccccccc is unresolved. PSF-2026-1 and CVE-2026-8328 disagree.",
      "conflict: PSF-2026-1 (PSF) says affected: Affects versions <3.14.12. CVE-2026-8328 (OSV, derived) says not affected: Names commit aaaaaaaa as a fix. Not settled. The evidence does not settle which source applies.",
      "check: Still checking whether package version 3.14.11 at source commit cccccccc contains 2 linked changes. Read again after 2026-12-23T12:00:00Z. A linked pull request was closed without merging and no replacement change has been found; the fix may have landed another way. Verbose output lists the checks.",
    ]);
  });
});

describe("findingAnalysisRows verbose", () => {
  it("lists every conflicting claim with its origin, decision and links", () => {
    const rendered = text(
      findingAnalysisRows(tarAnalysis(), {
        verbose: true,
        listedUrls: new Set([GHSA_URL]),
      }),
    );
    expect(rendered.split("\n")).toEqual([
      "analysis: Package version 7.5.1 at source commit 64728e88 is affected. Commit 5330eb04 named as a fix by OSV's conversion of CVE-2025-64118 was already in the last affected package version 7.5.1.",
      "conflict: The link was already in the last affected package version 7.5.1.",
      "- GHSA-29xp-372q-xqph (OSV, published) says affected: Affects versions >=7.5.1 <7.5.2. [decided]",
      "- CVE-2025-64118 (OSV, derived) says not affected: Names commit 5330eb04 as a fix. Ruled out as the fix, in source commit 64728e88.",
      COMMIT_URL,
      CONVERSION_URL,
      "check: The linked pull request, cited by CVE-2025-64118 (OSV) and GHSA-29xp-372q-xqph (OSV), was closed without merging. Look for the replacement change in the advisory's other references.",
      PULL_URL,
    ]);
  });

  it("omits a reason that only restates agreeing sources and names manual checks", () => {
    const rows = findingAnalysisRows(
      {
        packageVersion: "1.100.0",
        sourceCommitSha: "d".repeat(40),
        conclusion: "AFFECTED",
        reasonCode: "SOURCES_AGREE",
        reason: "Package version 1.100.0 is affected.",
        conflicts: [],
        openChecks: [
          {
            code: "FIRST_RELEASE",
            sourceId: "GHSA-a",
            linkedCommitSha: "e".repeat(40),
            referenceUrl: "https://example.test/commit/e",
            sources: [
              { sourceId: "GHSA-a", sourcePublisher: "OSV" },
              { sourceId: "CVE-a", sourcePublisher: "OSV" },
              { sourceId: "CVE-a", sourcePublisher: "CVE_LIST" },
            ],
          },
          { code: "CHECK_NOT_REQUESTED" },
        ],
      },
      { verbose: true },
    );
    expect(text(rows).split("\n")).toEqual([
      "check: Not verified whether package version 1.100.0 at source commit dddddddd contains linked commit eeeeeeee, cited by GHSA-a (OSV), CVE-a (OSV) and CVE-a (CVE List). Check the release history.",
      "https://example.test/commit/e",
      "check: Not checked whether package version 1.100.0 at source commit dddddddd contains the linked change. Request this package version on its own to start the check.",
    ]);
  });

  it("omits incomplete-evidence boilerplate that only restates the verdict", () => {
    expect(
      findingAnalysisRows(
        {
          packageVersion: "10.9.4",
          conclusion: "AFFECTED",
          reasonCode: "EVIDENCE_INCOMPLETE",
          reason:
            "Package version 10.9.4 is affected. The applicable original claims could not all be verified.",
          claims: [],
          conflicts: [],
          openChecks: [],
        },
        { verbose: true },
      ),
    ).toEqual([]);
  });

  it("renders an unverified commit claim without a verdict on the fix", () => {
    const analysis = tarAnalysis();
    const linked = claim({
      id: "c4",
      kind: "LINKED_COMMIT",
      statement: "Links commit 5e1a8e63.",
      commitSha: "5e1a8e638600d3c3a2969b4de6a6ec44fa8d74c9",
      commitUrl: "https://github.com/isaacs/node-tar/commit/5e1a8e63",
      implies: "UNKNOWN",
      fixCheck: "UNVERIFIED",
      containedInSource: false,
    });
    const rendered = text(
      findingAnalysisRows(
        {
          ...analysis,
          conflicts: [
            {
              ...analysis.conflicts[0]!,
              claims: [...analysis.conflicts[0]!.claims, linked],
            },
          ],
        },
        { verbose: true, listedUrls: new Set([GHSA_URL]) },
      ),
    );
    expect(rendered).toContain(
      "- GHSA-29xp-372q-xqph (OSV, published): Links commit 5e1a8e63. Not in source commit 64728e88.\n",
    );
    expect(rendered).not.toMatch(/unverified|not verified as/i);
  });

  it("notes an unavailable analysis in verbose text only", () => {
    expect(
      text(findingAnalysisRows(null, { verbose: true, unavailable: true })),
    ).toBe(
      "analysis: Unavailable for this finding; read the report again later.",
    );
    expect(
      findingAnalysisRows(undefined, { verbose: false, unavailable: true }),
    ).toEqual([]);
    expect(findingAnalysisRows(null, { verbose: true })).toEqual([]);
  });

  it("names the backport link of a contained cherry-pick", () => {
    const rendered = text(
      findingAnalysisRows(containedFixAnalysis(), { verbose: true }),
    );
    expect(rendered).toContain(
      "- CVE-2026-8328 (OSV, published) says not affected: Names commit aaaaaaaa as a fix. Consistent with the fix boundary, in source commit cccccccc as cherry-pick bbbbbbbb. [decided]",
    );
    expect(rendered).toContain("https://example.test/pull/9");
    expect(rendered).toContain(`https://example.test/commit/${PICKED}`);
  });
});

describe("findingAnalysisLines", () => {
  it("hangs wrapped text, links and claims under the value column", () => {
    const lines = findingAnalysisLines(
      findingAnalysisRows(tarAnalysis(), {
        verbose: true,
        listedUrls: new Set([GHSA_URL]),
      }),
      (label) => `    ${label.padEnd(12)} `,
      72,
    );
    const hang = " ".repeat(17);
    expect(lines[0]).toBe(
      "    analysis     Package version 7.5.1 at source commit 64728e88 is",
    );
    expect(lines[1]?.startsWith(`${hang}affected.`)).toBe(true);
    expect(lines).toContain(
      `${hang}- CVE-2025-64118 (OSV, derived) says not affected:`,
    );
    expect(lines).toContain(
      `${hang}  Names commit 5330eb04 as a fix. Ruled out as the fix,`,
    );
    expect(lines).toContain(`${hang}  ${COMMIT_URL}`);
    expect(lines).toContain(`${hang}${PULL_URL}`);
    for (const line of lines) {
      if (!line.includes("https://"))
        expect(line.length).toBeLessThanOrEqual(72);
      expect(line).toMatch(/^[\x20-\x7e]*$/);
    }
  });

  it("neutralizes terminal controls in backend text", () => {
    const analysis = containedFixAnalysis();
    const [line] = findingAnalysisLines(
      findingAnalysisRows(
        { ...analysis, reason: "Not affected.\u001b[31m Spoofed" },
        { verbose: false },
      ),
      (label) => `    ${label.padEnd(8)} `,
      200,
    );
    expect(line).toBe("    analysis Not affected. Spoofed.");
  });
});

describe("normaliseFindingAnalysis", () => {
  it("drops null fields and empty lists without losing values", () => {
    const normalised = normaliseFindingAnalysis({
      ...tarAnalysis(),
      openChecks: [],
    });
    expect(normalised).not.toHaveProperty("openChecks");
    expect(normalised?.claims?.[0]).toEqual({
      id: "c0",
      sourcePublisher: "GITHUB_PROJECT",
      sourceId: "GHSA-29xp-372q-xqph",
      sourceUrl: GHSA_URL,
      origin: "PUBLISHED",
      kind: "AFFECTED_VERSIONS",
      statement: "Affects versions =7.5.1.",
      versionRange: "=7.5.1",
      implies: "AFFECTED",
    });
    expect(normalised?.conflicts?.[0]?.claims[1]).toMatchObject({
      fixCheck: "RULED_OUT",
      containedInSource: true,
    });
    expect(normaliseFindingAnalysis(null)).toBeUndefined();
  });
});

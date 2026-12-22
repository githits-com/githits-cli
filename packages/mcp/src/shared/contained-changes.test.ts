import { describe, expect, it } from "bun:test";
import type { AdvisoryContainedChanges } from "@githits/core-internal";
import {
  compactContainedChanges,
  type LinkedChangeContext,
  linkedAssessment,
  linkedChangeDetailLines,
  linkedChangeRows,
  linkedRelease,
  normaliseContainedChanges,
} from "./contained-changes.js";

const linked = "a".repeat(40);
const contained = "b".repeat(40);
const inspected = "c".repeat(40);
const item = {
  kind: "CHERRY_PICK",
  sourceId: "GHSA-fixture",
  sourcePublisher: "GITHUB",
  referenceRole: "PATCH",
  linkedCommitSha: linked,
  containedCommitSha: contained,
  sourceUrl: "https://example.test/advisory",
  referenceUrl: "https://example.test/pull/42",
  commitUrl: "https://example.test/commit/bbbbbbbb",
  backportUrl: "https://example.test/pull/43",
};
const finding = { id: "GHSA-fixture", aliases: ["CVE-same"] };
const release = linkedRelease("npm", "tar", "7.5.1");
const open: LinkedChangeContext = {
  release,
  verbose: false,
  assessment: "open",
};
const verbose = (
  assessment: LinkedChangeContext["assessment"] = "open",
): LinkedChangeContext => ({ release, verbose: true, assessment });
const texts = (
  changes: AdvisoryContainedChanges,
  context: LinkedChangeContext,
  subject = finding,
): string[] =>
  linkedChangeRows(changes, subject, context).map(({ text }) => text);

describe("linkedAssessment", () => {
  it("settles only findings the advisory row labels affected or non-affecting", () => {
    expect(linkedAssessment("AFFECTED", true)).toBe("affected");
    expect(linkedAssessment(undefined, true)).toBe("affected");
    expect(linkedAssessment("NON_AFFECTING", false)).toBe("settled");
    expect(linkedAssessment(undefined, false)).toBe("settled");
    expect(linkedAssessment("UNKNOWN", undefined)).toBe("open");
    expect(linkedAssessment("NOT_ASSESSED", undefined)).toBe("open");
    expect(linkedAssessment(undefined, undefined)).toBe("open");
  });
});

describe("linkedChangeRows", () => {
  const patch = { ...item, kind: "COMMIT", sourceId: "CVE-other" };

  it("names the package version and its source commit on an open finding", () => {
    expect(
      texts({ inspectedCommitSha: inspected, items: [patch] }, open),
    ).toEqual([
      "npm tar 7.5.1 source (commit cccccccc) contains commit bbbbbbbb, which CVE-other marks as a patch.",
    ]);
    expect(texts({ items: [patch] }, open)).toEqual([
      "npm tar 7.5.1 source contains commit bbbbbbbb, which CVE-other marks as a patch.",
    ]);
  });

  it("shows nothing in compact output on an affected or settled finding", () => {
    const changes = { inspectedCommitSha: inspected, items: [patch] };
    for (const assessment of ["affected", "settled"] as const)
      expect(texts(changes, { ...open, assessment })).toEqual([]);
  });

  it("states that an affected version still matches the advisory in verbose output", () => {
    expect(
      texts(
        { inspectedCommitSha: inspected, items: [patch] },
        verbose("affected"),
      ),
    ).toEqual([
      "npm tar 7.5.1 source (commit cccccccc) contains commit bbbbbbbb, which CVE-other marks as a patch, but this version still matches the advisory.",
    ]);
  });

  it("calls the finding and its aliases the advisory", () => {
    const text = (sourceId: string, referenceRole: string): string =>
      texts({ items: [{ ...patch, sourceId, referenceRole }] }, open)[0] ?? "";
    expect(text("GHSA-fixture", "PATCH")).toEndWith(
      "which the advisory marks as a patch.",
    );
    expect(text("CVE-same", "PATCH")).toEndWith(
      "which the advisory marks as a patch.",
    );
    expect(text("CVE-same", "RELATED")).toEndWith(
      "which the advisory references.",
    );
    expect(text("PYSEC-other", "RELATED")).toEndWith(
      "which PYSEC-other references.",
    );
  });

  it("names each kind of contained change", () => {
    const text = (kind: string): string =>
      texts({ items: [{ ...item, kind }] }, open)[0] ?? "";
    expect(text("CHERRY_PICK")).toContain(
      "contains cherry-pick bbbbbbbb of commit aaaaaaaa,",
    );
    expect(text("MERGED_PULL")).toContain(
      "contains pull request merge commit bbbbbbbb,",
    );
    expect(text("COMMIT")).toContain("contains commit bbbbbbbb,");
  });

  it("joins every source that links one change into one row", () => {
    const related = {
      ...patch,
      sourceId: "PYSEC-other",
      referenceRole: "RELATED",
    };
    const second = { ...patch, sourceId: "OSV-second" };
    expect(texts({ items: [related, patch, second] }, verbose())).toEqual([
      "npm tar 7.5.1 source contains commit bbbbbbbb, which CVE-other and OSV-second mark as a patch and PYSEC-other references.",
    ]);
  });

  it("counts distinct changes in compact output and lists each in verbose output", () => {
    const changes = {
      items: [
        item,
        { ...item, kind: "COMMIT", referenceRole: "RELATED" },
        { ...item, kind: "MERGED_PULL", referenceRole: "RELATED" },
      ],
    };
    expect(texts(changes, open)).toEqual([
      "npm tar 7.5.1 source contains 3 linked changes, 1 marked as a patch.",
    ]);
    expect(texts(changes, verbose())).toHaveLength(3);
  });

  it("links each verbose row once and omits advisory links the block already prints", () => {
    const rows = linkedChangeRows(
      { items: [item, { ...item, sourceId: "CVE-same" }] },
      finding,
      { ...verbose(), listedAdvisoryUrls: new Set([item.sourceUrl]) },
    );
    expect(rows.map(({ urls }) => urls)).toEqual([
      [item.commitUrl, item.referenceUrl, item.backportUrl],
    ]);
    expect(linkedChangeRows({ items: [item] }, finding, open)[0]?.urls).toEqual(
      [],
    );
  });

  it("keeps the patch-marked JSON records when text merges them", () => {
    const changes = { items: [{ ...item, referenceRole: "RELATED" }, item] };
    expect(texts(changes, open)).toEqual([
      "npm tar 7.5.1 source contains cherry-pick bbbbbbbb of commit aaaaaaaa, which the advisory marks as a patch.",
    ]);
    expect(compactContainedChanges(changes, {})?.items).toHaveLength(2);
    expect(normaliseContainedChanges(changes)?.items).toHaveLength(2);
  });
});

describe("open checks", () => {
  const check = (code: string, extra: object = {}) => ({ code, ...extra });
  const checkText = (
    openChecks: NonNullable<AdvisoryContainedChanges["openChecks"]>,
  ): string[] => texts({ openChecks }, verbose());

  it("shows open checks only in verbose output, with the explicit subject", () => {
    const changes = { openChecks: [check("RELEASE_LINE_UNKNOWN")] };
    expect(texts(changes, open)).toEqual([]);
    expect(
      linkedChangeRows(changes, finding, {
        ...verbose(),
        release: linkedRelease("npm", "lodash", "4.17.20"),
      }).map(({ text }) => text),
    ).toEqual([
      "Not verified whether npm lodash 4.17.20 source contains the linked change. Check the release tag and previous stable tag.",
    ]);
  });

  it.each([
    "SOURCE_CHANGED",
    "MERGE_PENDING",
    "ANCESTRY_PENDING",
    "BACKPORT_PENDING",
  ])("treats %s as pending even without a retry time", (code) => {
    expect(checkText([check(code)])).toEqual([
      "Still checking whether npm tar 7.5.1 source contains the linked change. Read again after the check finishes.",
    ]);
  });

  it.each([
    [
      "RELEASE_COMMIT_UNKNOWN",
      "which commit the published version was built from",
    ],
    ["REPOSITORY_CHANGED", "the repository address and owner"],
    ["LINKED_CHANGE_UNREADABLE", "the linked pull request"],
    [
      "PULL_NOT_MERGED",
      "the closed, unmerged pull request for a replacement change",
    ],
    [
      "MERGE_UNVERIFIED",
      "the pull request's access, merge status and destination",
    ],
    ["ANCESTRY_UNCHECKED", "the linked commit against the version's source"],
    [
      "PROVIDER_UNSUPPORTED",
      "the linked commit against the version's source locally",
    ],
    ["BACKPORT_UNCHECKED", "the maintenance history for a backport"],
    ["RELEASE_LINE_UNKNOWN", "the release tag and previous stable tag"],
    ["FIRST_RELEASE", "the release history"],
    ["HISTORY_TIMEOUT", "the release history for a backport"],
    ["AMBIGUOUS_MATCH", "the candidate changes in the release history"],
    ["BACKPORT_LIMIT_REACHED", "the release history for a backport"],
    ["LIMIT_REACHED", "the linked change in the release history"],
  ])("shows the action for %s", (code, action) => {
    expect(checkText([check(code)])).toEqual([
      `Not verified whether npm tar 7.5.1 source contains the linked change. Check ${action}.`,
    ]);
  });

  it("asks for a separate request when no check was started", () => {
    expect(
      checkText([check("CHECK_NOT_REQUESTED"), check("FIRST_RELEASE")]),
    ).toEqual([
      "Not verified whether npm tar 7.5.1 source contains the linked changes. Check the release history. Request this version separately to start verification.",
    ]);
  });

  it("groups mixed checks in one row and honors the latest scheduled retry", () => {
    expect(
      checkText([
        check("BACKPORT_PENDING", { retryAt: "2026-12-19T10:00:00Z" }),
        check("HISTORY_TIMEOUT", { retryAt: "2026-12-19T11:00:00Z" }),
        check("FIRST_RELEASE"),
      ]),
    ).toEqual([
      "Still checking whether npm tar 7.5.1 source contains the linked changes. Read again after 2026-12-19T11:00:00Z. Not verified whether npm tar 7.5.1 source contains the linked changes. Check the release history.",
    ]);
  });

  it("joins a closed pull request with other actions", () => {
    expect(
      checkText([check("PULL_NOT_MERGED"), check("REPOSITORY_CHANGED")])[0],
    ).toContain(
      "Check the closed, unmerged pull request for a replacement change and the repository address and owner.",
    );
  });

  it("keeps each check reference link once", () => {
    const reference = check("LINKED_CHANGE_UNREADABLE", {
      sourceId: "GHSA-manual",
      referenceUrl: "https://example.test/pull/42",
    });
    expect(
      linkedChangeRows(
        { openChecks: [reference, reference] },
        finding,
        verbose(),
      )[0]?.urls,
    ).toEqual(["https://example.test/pull/42"]);
  });
});

describe("linkedChangeDetailLines", () => {
  it("wraps text and hangs each link under the value column", () => {
    expect(
      linkedChangeDetailLines(
        [
          {
            text: "npm tar 7.5.1 source (commit cccccccc) contains commit bbbbbbbb, which CVE-other marks as a patch.",
            urls: ["https://example.test/commit/bbbbbbbb"],
          },
        ],
        "    linked       ",
        60,
      ),
    ).toEqual([
      "    linked       npm tar 7.5.1 source (commit cccccccc)",
      "                 contains commit bbbbbbbb, which CVE-other",
      "                 marks as a patch.",
      "                 https://example.test/commit/bbbbbbbb",
    ]);
  });
});

it("keeps exact SHAs and omits nullable fields and empty lists in JSON", () => {
  const cases: Array<AdvisoryContainedChanges | null> = [
    null,
    {},
    { inspectedCommitSha: null, items: [], openChecks: [] },
  ];
  for (const changes of cases) {
    expect(normaliseContainedChanges(changes)).toBeUndefined();
    expect(linkedChangeRows(changes, finding, verbose())).toEqual([]);
  }
  const changes = normaliseContainedChanges({
    inspectedCommitSha: linked,
    items: [{ ...item, backportUrl: null }],
    openChecks: [],
  });
  const { backportUrl: _, ...expectedItem } = item;
  expect(JSON.parse(JSON.stringify(changes))).toEqual({
    inspectedCommitSha: linked,
    items: [expectedItem],
  });
  expect(
    JSON.parse(
      JSON.stringify(
        normaliseContainedChanges({
          openChecks: [
            {
              code: "CHECK_NOT_REQUESTED",
              retryAt: null,
              referenceUrl: null,
              linkedCommitSha: null,
            },
          ],
        }),
      ),
    ),
  ).toEqual({ openChecks: [{ code: "CHECK_NOT_REQUESTED" }] });
});

it("keeps commit and backport links, differing SHAs and distinct sources only in compact JSON", () => {
  const finding = { id: "GHSA-fixture", aliases: ["CVE-same"] };
  const compact = compactContainedChanges(
    {
      inspectedCommitSha: linked,
      items: [
        item,
        {
          ...item,
          containedCommitSha: linked,
          sourceId: "CVE-same",
          backportUrl: null,
        },
        { ...item, sourceId: "PYSEC-other" },
      ],
      openChecks: [
        {
          code: "BACKPORT_PENDING",
          sourceId: "CVE-same",
          sourcePublisher: "GITHUB",
          linkedCommitSha: linked,
          referenceUrl: item.referenceUrl,
          retryAt: "2026-12-19T14:00:00Z",
        },
        { code: "RELEASE_COMMIT_UNKNOWN", sourceId: "PYSEC-other" },
      ],
    },
    finding,
  );
  const projected = {
    kind: item.kind,
    referenceRole: item.referenceRole,
    containedCommitSha: contained,
    commitUrl: item.commitUrl,
    linkedCommitSha: linked,
    backportUrl: item.backportUrl,
  };
  expect(JSON.parse(JSON.stringify(compact))).toEqual({
    items: [
      projected,
      {
        kind: item.kind,
        referenceRole: item.referenceRole,
        containedCommitSha: linked,
        commitUrl: item.commitUrl,
      },
      { ...projected, sourceId: "PYSEC-other" },
    ],
    openChecks: [
      { code: "BACKPORT_PENDING", retryAt: "2026-12-19T14:00:00Z" },
      { code: "RELEASE_COMMIT_UNKNOWN", sourceId: "PYSEC-other" },
    ],
  });
  expect(
    compactContainedChanges(
      { inspectedCommitSha: linked, items: [], openChecks: [] },
      finding,
    ),
  ).toBeUndefined();
});

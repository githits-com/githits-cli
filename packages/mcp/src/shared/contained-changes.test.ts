import { expect, it } from "bun:test";
import type { AdvisoryContainedChanges } from "@githits/core-internal";
import {
  compactContainedChanges,
  compactOpenCheckLines,
  containedChangeLines,
  hiddenContainedChangeLine,
  normaliseContainedChanges,
} from "./contained-changes.js";

const linked = "a".repeat(40);
const contained = "b".repeat(40);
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

it("keeps compact observations to one line and expands every item and link in verbose text", () => {
  const changes = {
    items: [
      item,
      {
        ...item,
        kind: "LINKED_COMMIT",
        referenceRole: "RELATED",
        containedCommitSha: linked,
      },
      {
        ...item,
        kind: "MERGED_PULL",
        referenceRole: "RELATED",
        containedCommitSha: linked,
      },
    ],
  };
  expect(containedChangeLines(changes, false)).toEqual([
    "Release contains 2 linked changes, 1 marked as patch.",
  ]);
  const verbose = containedChangeLines(changes, true, {
    id: "GHSA-fixture",
  }).join("\n");
  expect(verbose).toContain("commit aaaaaaaa.");
  expect(verbose).toContain("pull request merge aaaaaaaa.");
  expect(verbose.match(/marked as patch/g)).toHaveLength(1);
  for (const url of [
    item.sourceUrl,
    item.referenceUrl,
    item.commitUrl,
    item.backportUrl,
  ]) {
    expect(verbose).toContain(url);
  }
});

it("shows one verbose entry when several sources link the same change", () => {
  const finding = { id: "GHSA-fixture", aliases: ["CVE-same"] };
  const related = {
    ...item,
    kind: "LINKED_COMMIT",
    referenceRole: "RELATED",
    linkedCommitSha: contained,
    sourceUrl: "https://example.test/advisory-related",
  };
  const patch = {
    ...related,
    sourceId: "CVE-same",
    referenceRole: "PATCH",
    sourceUrl: "https://example.test/advisory-patch",
  };
  expect(
    containedChangeLines({ items: [related, patch] }, true, finding),
  ).toEqual([
    "Release contains a linked change: commit bbbbbbbb (marked as patch).",
    `Commit: ${item.commitUrl}`,
    `Reference: ${item.referenceUrl}`,
    `Backport: ${item.backportUrl}`,
    "Advisory: https://example.test/advisory-related",
    "Advisory: https://example.test/advisory-patch",
  ]);
});

it("keeps a distinct source when it shares a verbose entry", () => {
  const finding = { id: "GHSA-fixture", aliases: ["CVE-same"] };
  const patch = { ...item, kind: "LINKED_COMMIT", sourceId: "CVE-same" };
  const related = {
    ...patch,
    sourceId: "PYSEC-other",
    referenceRole: "RELATED",
  };
  expect(
    containedChangeLines({ items: [related, patch] }, true, finding)[0],
  ).toBe(
    "Release contains a linked change: commit bbbbbbbb (marked as patch); also linked by PYSEC-other.",
  );
});

it.each([
  [["PULL_NOT_MERGED", "REPOSITORY_CHANGED"]],
  [["REPOSITORY_CHANGED", "PULL_NOT_MERGED"]],
])("joins a closed pull request with other actions (%j)", (codes) => {
  const line = containedChangeLines(
    { openChecks: codes.map((code) => ({ code })) },
    true,
  )[0];
  expect(line).toContain(
    "the closed, unmerged pull request for a replacement change",
  );
  expect(line).toContain(" and ");
  expect(line).toContain("the repository address and owner");
});

it("names a closed pull request in compact text", () => {
  expect(
    compactOpenCheckLines(
      [
        {
          id: "GHSA-x",
          containedChanges: { openChecks: [{ code: "PULL_NOT_MERGED" }] },
        },
      ],
      "cli",
    ),
  ).toEqual([
    "Linked change not verified for 1 advisory: check the closed, unmerged pull request for a replacement change. Details: --verbose",
  ]);
});

it("keeps distinct sources and suppresses matching IDs and aliases in text", () => {
  const finding = { id: "GHSA-fixture", aliases: ["CVE-same"] };
  const text = (sourceId: string, referenceRole: string): string =>
    containedChangeLines(
      { items: [{ ...item, sourceId, sourcePublisher: "OSV", referenceRole }] },
      false,
      finding,
    )[0]!;
  expect(text("GHSA-fixture", "PATCH")).toEndWith(
    "of aaaaaaaa (marked as patch).",
  );
  expect(text("CVE-same", "PATCH")).toEndWith("of aaaaaaaa (marked as patch).");
  expect(text("CVE-same", "RELATED")).toEndWith("of aaaaaaaa.");
  expect(text("PYSEC-other", "PATCH")).toEndWith(
    "(OSV PYSEC-other, marked as patch).",
  );
  expect(text("PYSEC-other", "RELATED")).toEndWith("(linked by PYSEC-other).");
});

it.each([
  "SOURCE_CHANGED",
  "MERGE_PENDING",
  "ANCESTRY_PENDING",
  "BACKPORT_PENDING",
])("groups %s with pending checks even without a retry time", (code) => {
  expect(containedChangeLines({ openChecks: [{ code }] }, true)).toEqual([
    "Linked change still being checked. Read again after the check finishes.",
  ]);
});

it.each([
  ["RELEASE_COMMIT_UNKNOWN", "the commit behind the public release"],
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
  ["ANCESTRY_UNCHECKED", "the linked commit against the release"],
  ["PROVIDER_UNSUPPORTED", "the linked commit against the release locally"],
  ["BACKPORT_UNCHECKED", "the maintenance history for a backport"],
  ["RELEASE_LINE_UNKNOWN", "the release tag and previous stable tag"],
  ["FIRST_RELEASE", "the release history"],
  ["HISTORY_TIMEOUT", "the release history for a backport"],
  ["AMBIGUOUS_MATCH", "the candidate changes in the release history"],
  ["BACKPORT_LIMIT_REACHED", "the release history for a backport"],
  ["LIMIT_REACHED", "the linked change in the release history"],
])("shows the action for %s", (code, action) => {
  expect(containedChangeLines({ openChecks: [{ code }] }, true)).toEqual([
    `Linked change not verified. Check ${action}.`,
  ]);
});

it("asks for a separate release request when no check was started", () => {
  const changes = {
    openChecks: [{ code: "CHECK_NOT_REQUESTED" }, { code: "FIRST_RELEASE" }],
  };
  expect(containedChangeLines(changes, true)).toEqual([
    "Linked change not verified. Check the release history. Request this release separately to start verification.",
  ]);
});

it("groups mixed checks in one note and honors scheduled retries even for manual codes", () => {
  const changes = {
    openChecks: [
      { code: "BACKPORT_PENDING", retryAt: "2026-12-19T10:00:00Z" },
      { code: "HISTORY_TIMEOUT", retryAt: "2026-12-19T11:00:00Z" },
      { code: "FIRST_RELEASE" },
      { code: "FIRST_RELEASE" },
    ],
  };
  expect(containedChangeLines(changes, true)).toEqual([
    "Linked change still being checked. Read again after 2026-12-19T11:00:00Z. Linked change not verified. Check the release history.",
  ]);
});

it("groups open checks by advisory and action, with the earliest scheduled retry", () => {
  const rows = [
    {
      id: "GHSA-first",
      containedChanges: {
        openChecks: [
          { code: "HISTORY_TIMEOUT" },
          { code: "BACKPORT_LIMIT_REACHED" },
          { code: "FIRST_RELEASE" },
          { code: "MERGE_UNVERIFIED", retryAt: "2026-12-19T13:00:00Z" },
          { code: "MERGE_PENDING", retryAt: "2026-12-19T14:00:00Z" },
        ],
      },
    },
    {
      id: "GHSA-second",
      containedChanges: {
        openChecks: [
          { code: "FIRST_RELEASE" },
          { code: "REPOSITORY_CHANGED" },
          { code: "BACKPORT_LIMIT_REACHED" },
          { code: "BACKPORT_PENDING" },
          { code: "SOURCE_CHANGED", retryAt: "2026-12-19T12:00:00Z" },
        ],
      },
    },
    {
      id: "GHSA-third",
      containedChanges: {
        openChecks: [
          { code: "FIRST_RELEASE" },
          { code: "CHECK_NOT_REQUESTED" },
          { code: "REPOSITORY_CHANGED" },
        ],
      },
    },
  ];
  expect(
    compactOpenCheckLines(
      [{ containedChanges: { openChecks: [{ code: "MERGE_PENDING" }] } }],
      "cli",
    ),
  ).toEqual([
    "Linked-change check pending for 1 advisory; read again after the check finishes.",
  ]);
  expect(compactOpenCheckLines(rows, "mcp", "Target")).toEqual([
    "Target: linked-change checks pending for 2 advisories; read again after 2026-12-19T12:00:00Z.",
    "Target: linked changes not verified for 3 advisories; check the release history. Details: verbose=true",
    "Target: linked changes not verified for 2 advisories; check the release history for a backport. Details: verbose=true",
    "Target: +3 other checks. Details: verbose=true",
  ]);
});

it("uses the patch observation for a commit and keeps both records in JSON", () => {
  const changes = {
    items: [{ ...item, referenceRole: "RELATED" }, item],
  };
  expect(containedChangeLines(changes, false, { id: "GHSA-fixture" })).toEqual([
    "Release contains a linked change: cherry-pick bbbbbbbb of aaaaaaaa (marked as patch).",
  ]);
  expect(compactContainedChanges(changes, {})?.items).toHaveLength(2);
  expect(normaliseContainedChanges(changes)?.items).toHaveLength(2);
  const hidden = ["A", "B", "C", "D"].map((id) => ({
    id,
    containedChanges: changes,
  }));
  expect(hiddenContainedChangeLine(hidden.slice(0, 3), "Current")).toBe(
    "Current contains linked patches for 3 more advisories (A, B, C).",
  );
  expect(hiddenContainedChangeLine(hidden, "Target")).toBe(
    "Target contains linked patches for 4 more advisories.",
  );
  expect(hiddenContainedChangeLine(hidden.slice(0, 1), "Current", false)).toBe(
    "Current contains linked patches for 1 advisory (A).",
  );
});

it("keeps the original and link for an open check in verbose text", () => {
  const check = {
    code: "LINKED_CHANGE_UNREADABLE",
    sourceId: "GHSA-manual",
    referenceUrl: "https://example.test/pull/42",
  };
  expect(containedChangeLines({ openChecks: [check, check] }, true)).toEqual([
    "Linked change not verified. Check the linked pull request.",
    "Open check reference (GHSA-manual): https://example.test/pull/42",
  ]);
  expect(containedChangeLines({ openChecks: [check] }, false)).toEqual([]);
});

it("keeps exact SHAs and omits nullable fields and empty lists in JSON", () => {
  const cases: Array<AdvisoryContainedChanges | null> = [
    null,
    {},
    { inspectedCommitSha: null, items: [], openChecks: [] },
  ];
  for (const changes of cases) {
    expect(normaliseContainedChanges(changes)).toBeUndefined();
    expect(containedChangeLines(changes, false)).toEqual([]);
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

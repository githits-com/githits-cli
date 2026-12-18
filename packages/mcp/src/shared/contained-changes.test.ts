import { expect, it } from "bun:test";
import type { AdvisoryContainedChanges } from "@githits/core-internal";
import {
  compactContainedChanges,
  containedChangeLines,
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
    "Release contains 3 linked changes including cherry-pick bbbbbbbb of aaaaaaaa (GHSA-fixture, marked as patch)",
  ]);
  const verbose = containedChangeLines(changes, true).join("\n");
  expect(verbose).toContain("commit aaaaaaaa (GHSA-fixture)");
  expect(verbose).toContain("pull request merge aaaaaaaa (GHSA-fixture)");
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

it.each([
  "SOURCE_CHANGED",
  "MERGE_PENDING",
  "ANCESTRY_PENDING",
  "BACKPORT_PENDING",
])("groups %s with pending checks even without a retry time", (code) => {
  expect(containedChangeLines({ openChecks: [{ code }] }, false)).toEqual([
    "Linked change still being checked. Read again after the check finishes.",
  ]);
});

it.each([
  ["RELEASE_COMMIT_UNKNOWN", "the commit behind the public release"],
  ["REPOSITORY_CHANGED", "the repository address"],
  ["LINKED_CHANGE_UNREADABLE", "the linked pull request"],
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
  expect(containedChangeLines({ openChecks: [{ code }] }, false)).toEqual([
    `Linked change not verified. Check ${action}.`,
  ]);
});

it("asks for a separate release request when no check was started", () => {
  const changes = {
    openChecks: [{ code: "CHECK_NOT_REQUESTED" }, { code: "FIRST_RELEASE" }],
  };
  expect(containedChangeLines(changes, false)).toEqual([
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
  expect(containedChangeLines(changes, false)).toEqual([
    "Linked change still being checked. Read again after 2026-12-19T11:00:00Z. Linked change not verified. Check the release history.",
  ]);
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
  expect(containedChangeLines({ openChecks: [check] }, false)).toHaveLength(1);
});

it("keeps exact SHAs and omits nullable fields and empty lists in JSON", () => {
  const cases: Array<AdvisoryContainedChanges | null> = [
    null,
    {},
    { inspectedCommitSha: null, items: [], openChecks: [] },
  ];
  for (const changes of cases) {
    expect(compactContainedChanges(changes)).toBeUndefined();
    expect(containedChangeLines(changes, false)).toEqual([]);
  }
  const changes = compactContainedChanges({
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
        compactContainedChanges({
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

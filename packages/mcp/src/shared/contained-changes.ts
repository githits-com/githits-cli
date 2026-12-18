import type { AdvisoryContainedChanges } from "@githits/core-internal";
import { isPublicationUrl } from "./advisory-publication-links.js";
import { sanitizeTerminalText } from "./terminal-text.js";

type Item = NonNullable<AdvisoryContainedChanges["items"]>[number];

/** Preserve exact source evidence in JSON and omit absent fields. */
export function compactContainedChanges(
  changes: AdvisoryContainedChanges | null | undefined,
): AdvisoryContainedChanges | undefined {
  if (!changes) return undefined;
  const { inspectedCommitSha, items, openChecks } = changes;
  if (!inspectedCommitSha && !items?.length && !openChecks?.length)
    return undefined;
  return {
    inspectedCommitSha: inspectedCommitSha ?? undefined,
    items: items?.length
      ? items.map((item) => ({
          ...item,
          backportUrl: item.backportUrl ?? undefined,
        }))
      : undefined,
    openChecks: openChecks?.length
      ? openChecks.map((check) => ({
          ...check,
          referenceUrl: check.referenceUrl ?? undefined,
          linkedCommitSha: check.linkedCommitSha ?? undefined,
          retryAt: check.retryAt ?? undefined,
        }))
      : undefined,
  };
}

function itemText(item: Item): string {
  const contained = item.containedCommitSha.slice(0, 8);
  const linked = item.linkedCommitSha.slice(0, 8);
  const change =
    item.kind === "CHERRY_PICK"
      ? `cherry-pick ${contained} of ${linked}`
      : item.kind === "MERGED_PULL"
        ? `pull request merge ${contained}`
        : `commit ${contained}`;
  const role = item.referenceRole === "PATCH" ? ", marked as patch" : "";
  return sanitizeTerminalText(`${change} (${item.sourceId}${role})`);
}

const pendingChecks = new Set([
  "SOURCE_CHANGED",
  "MERGE_PENDING",
  "ANCESTRY_PENDING",
  "BACKPORT_PENDING",
]);

const manualActions = new Map([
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
]);

function openCheckText(
  checks: NonNullable<AdvisoryContainedChanges["openChecks"]>,
): string {
  let pending = false;
  let requestSeparate = false;
  let retryAt: string | undefined;
  const actions = new Set<string>();
  for (const check of checks) {
    if (check.retryAt || pendingChecks.has(check.code)) {
      pending = true;
      if (
        check.retryAt &&
        (!retryAt || Date.parse(check.retryAt) > Date.parse(retryAt))
      )
        retryAt = check.retryAt;
    } else if (check.code === "CHECK_NOT_REQUESTED") {
      requestSeparate = true;
    } else {
      actions.add(
        manualActions.get(check.code) ??
          "the linked change in the release history",
      );
    }
  }
  const pendingText = retryAt
    ? `Linked change still being checked. Read again after ${sanitizeTerminalText(retryAt)}.`
    : "Linked change still being checked. Read again after the check finishes.";
  const manualActionsText = [
    actions.size ? `Check ${[...actions].join(" and ")}.` : undefined,
    requestSeparate
      ? "Request this release separately to start verification."
      : undefined,
  ]
    .filter(Boolean)
    .join(" ");
  return [
    pending ? pendingText : undefined,
    manualActionsText
      ? `Linked change not verified. ${manualActionsText}`
      : undefined,
  ]
    .filter(Boolean)
    .join(" ");
}

/** Render evidence beside the finding without changing its assessment. */
export function containedChangeLines(
  changes: AdvisoryContainedChanges | null | undefined,
  verbose: boolean,
): string[] {
  const lines: string[] = [];
  const items = changes?.items ?? [];
  if (verbose) {
    for (const item of items) {
      lines.push(`Release contains a linked change: ${itemText(item)}`);
      const links = new Map<string, string>();
      for (const [label, url] of [
        ["Commit", item.commitUrl],
        ["Reference", item.referenceUrl],
        ["Backport", item.backportUrl],
        ["Advisory", item.sourceUrl],
      ] as const) {
        if (url && isPublicationUrl(url) && !links.has(url))
          links.set(url, label);
      }
      for (const [url, label] of links) lines.push(`${label}: ${url}`);
    }
  } else {
    const [first] = items;
    if (first) {
      const count =
        items.length > 1 ? `${items.length} linked changes` : "a linked change";
      const example = items.length > 1 ? " including" : ":";
      lines.push(`Release contains ${count}${example} ${itemText(first)}`);
    }
  }
  if (changes?.openChecks?.length) {
    lines.push(openCheckText(changes.openChecks));
    if (verbose) {
      const references = new Set<string>();
      for (const { sourceId, referenceUrl } of changes.openChecks) {
        if (referenceUrl && isPublicationUrl(referenceUrl)) {
          const advisory = sourceId
            ? ` (${sanitizeTerminalText(sourceId)})`
            : "";
          references.add(`Open check reference${advisory}: ${referenceUrl}`);
        }
      }
      lines.push(...references);
    }
  }
  return lines;
}

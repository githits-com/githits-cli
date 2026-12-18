import type { AdvisoryContainedChanges } from "@githits/core-internal";
import { isPublicationUrl } from "./advisory-publication-links.js";
import { sanitizeTerminalText } from "./terminal-text.js";

type Item = NonNullable<AdvisoryContainedChanges["items"]>[number];
type CompactItem = Omit<Item, "sourceId" | "linkedCommitSha"> &
  Partial<Pick<Item, "sourceId" | "linkedCommitSha">>;

export interface ProjectedContainedChanges
  extends Omit<AdvisoryContainedChanges, "items"> {
  items?: CompactItem[];
}

interface Finding {
  id?: string;
  aliases?: readonly string[];
}

interface TextContext {
  side?: "Current" | "Target";
  nameFinding?: true;
  listedAdvisoryUrls?: ReadonlySet<string>;
}

function distinctSource(
  sourceId: string | undefined,
  finding: Finding,
): string | undefined {
  return sourceId === finding.id ||
    (sourceId && finding.aliases?.includes(sourceId))
    ? undefined
    : sourceId;
}

/** Preserve exact source evidence in JSON and omit absent fields. */
export function normaliseContainedChanges(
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

/** Keep release commit links and omit locators already available on the finding. */
export function compactContainedChanges(
  changes: AdvisoryContainedChanges | null | undefined,
  finding: Finding,
): ProjectedContainedChanges | undefined {
  if (!changes?.items?.length && !changes?.openChecks?.length) return undefined;
  return {
    items: changes.items?.length
      ? changes.items.map((item) => ({
          kind: item.kind,
          referenceRole: item.referenceRole,
          containedCommitSha: item.containedCommitSha,
          commitUrl: item.commitUrl,
          linkedCommitSha:
            item.linkedCommitSha === item.containedCommitSha
              ? undefined
              : item.linkedCommitSha,
          backportUrl: item.backportUrl ?? undefined,
          sourceId: distinctSource(item.sourceId, finding),
        }))
      : undefined,
    openChecks: changes.openChecks?.length
      ? changes.openChecks.map((check) => ({
          code: check.code,
          retryAt: check.retryAt ?? undefined,
          sourceId: distinctSource(check.sourceId, finding),
        }))
      : undefined,
  };
}

function itemText(item: CompactItem, finding: Finding): string {
  const contained = item.containedCommitSha.slice(0, 8);
  const linked = item.linkedCommitSha?.slice(0, 8) ?? contained;
  const change =
    item.kind === "CHERRY_PICK"
      ? `cherry-pick ${contained} of ${linked}`
      : item.kind === "MERGED_PULL"
        ? `pull request merge ${contained}`
        : `commit ${contained}`;
  const source = distinctSource(item.sourceId, finding);
  const detail =
    item.referenceRole === "PATCH"
      ? [
          source && [item.sourcePublisher, source].filter(Boolean).join(" "),
          "marked as patch",
        ]
          .filter(Boolean)
          .join(", ")
      : source
        ? `linked by ${source}`
        : "";
  return sanitizeTerminalText(detail ? `${change} (${detail})` : change);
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
  subject: string,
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
    ? `${subject} still being checked. Read again after ${sanitizeTerminalText(retryAt)}.`
    : `${subject} still being checked. Read again after the check finishes.`;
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
      ? `${subject} not verified. ${manualActionsText}`
      : undefined,
  ]
    .filter(Boolean)
    .join(" ");
}

/** Render evidence beside the finding without changing its assessment. */
export function containedChangeLines(
  changes: ProjectedContainedChanges | null | undefined,
  verbose: boolean,
  finding: Finding = {},
  { side, nameFinding, listedAdvisoryUrls }: TextContext = {},
): string[] {
  const lines: string[] = [];
  const items = changes?.items ?? [];
  const id = finding.id ?? finding.aliases?.[0];
  const attribution =
    nameFinding && id ? ` for ${sanitizeTerminalText(id)}` : "";
  const release = side ?? "Release";
  const singleItem = (item: CompactItem): string =>
    `${release} contains a linked change${attribution}: ${itemText(item, finding)}.`;
  if (verbose) {
    for (const item of items) {
      lines.push(singleItem(item));
      const links = new Map<string, string>();
      for (const [label, url] of [
        ["Commit", item.commitUrl],
        ["Reference", item.referenceUrl],
        ["Backport", item.backportUrl],
        [
          "Advisory",
          item.sourceUrl && !listedAdvisoryUrls?.has(item.sourceUrl)
            ? item.sourceUrl
            : undefined,
        ],
      ] as const) {
        if (url && isPublicationUrl(url) && !links.has(url))
          links.set(url, label);
      }
      for (const [url, label] of links) lines.push(`${label}: ${url}`);
    }
  } else {
    const [first] = items;
    if (items.length > 1) {
      const patches = items.filter(
        ({ referenceRole }) => referenceRole === "PATCH",
      ).length;
      lines.push(
        `${release} contains ${items.length} linked changes${attribution}${patches ? `, ${patches} marked as patch` : ""}.`,
      );
    } else if (first) lines.push(singleItem(first));
  }
  if (changes?.openChecks?.length) {
    const subject = side
      ? `${side}: linked change${attribution}`
      : "Linked change";
    lines.push(openCheckText(changes.openChecks, subject));
    if (verbose) {
      const references = new Set<string>();
      for (const { sourceId, referenceUrl } of changes.openChecks) {
        if (referenceUrl && isPublicationUrl(referenceUrl)) {
          const source = distinctSource(sourceId, finding);
          const advisory = source ? ` (${sanitizeTerminalText(source)})` : "";
          references.add(`Open check reference${advisory}: ${referenceUrl}`);
        }
      }
      lines.push(...references);
    }
  }
  return lines;
}

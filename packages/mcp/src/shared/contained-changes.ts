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
  listedAdvisoryUrls?: ReadonlySet<string>;
}

interface FindingChanges extends Finding {
  containedChanges?: ProjectedContainedChanges | null;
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

/** Count each advisory once per action, even when several sources report it. */
export function compactOpenCheckLines(
  findings: readonly FindingChanges[],
  surface: "cli" | "mcp",
  side?: TextContext["side"],
): string[] {
  const pending = new Set<string | FindingChanges>();
  const manual = new Map<string, Set<string | FindingChanges>>();
  let retryAt: string | undefined;
  for (const finding of findings) {
    const identity = finding.id ?? finding.aliases?.[0] ?? finding;
    for (const check of finding.containedChanges?.openChecks ?? []) {
      if (check.retryAt || pendingChecks.has(check.code)) {
        pending.add(identity);
        if (
          check.retryAt &&
          (!retryAt || Date.parse(check.retryAt) < Date.parse(retryAt))
        )
          retryAt = check.retryAt;
      } else {
        const action =
          check.code === "CHECK_NOT_REQUESTED"
            ? "request this release separately to start verification"
            : `check ${manualActions.get(check.code) ?? "the linked change in the release history"}`;
        const affected = manual.get(action) ?? new Set();
        affected.add(identity);
        manual.set(action, affected);
      }
    }
  }
  const advisories = (count: number): string =>
    `${count} ${count === 1 ? "advisory" : "advisories"}`;
  const linked = side ? `${side}: linked` : "Linked";
  const details = `Details: ${surface === "mcp" ? "verbose=true" : "--verbose"}`;
  const lines: string[] = [];
  if (pending.size) {
    const checks = pending.size === 1 ? "check" : "checks";
    const completion =
      pending.size === 1 ? "the check finishes" : "the checks finish";
    const followUp = retryAt ? sanitizeTerminalText(retryAt) : completion;
    lines.push(
      `${linked}-change ${checks} pending for ${advisories(pending.size)}; read again after ${followUp}.`,
    );
  }
  const actions = [...manual.entries()].sort((a, b) => b[1].size - a[1].size);
  for (const [action, affected] of actions.slice(0, 2)) {
    const changes = affected.size === 1 ? "change" : "changes";
    lines.push(
      `${linked} ${changes} not verified for ${advisories(affected.size)}${side ? ";" : ":"} ${action}. ${details}`,
    );
  }
  const omitted = actions
    .slice(2)
    .reduce((sum, [, affected]) => sum + affected.size, 0);
  if (omitted > 0)
    lines.push(
      `${side ? `${side}: ` : ""}+${omitted} other ${omitted === 1 ? "check" : "checks"}. ${details}`,
    );
  return lines;
}

/** Summarize evidence for findings beyond a compact preview. */
export function hiddenContainedChangeLine(
  findings: readonly FindingChanges[],
  release = "Release",
  hasPreview = true,
): string | undefined {
  const withItems = findings.filter(
    (row) => row.containedChanges?.items?.length,
  );
  if (!withItems.length) return undefined;
  const patches = withItems.every((row) =>
    row.containedChanges?.items?.some((item) => item.referenceRole === "PATCH"),
  );
  const ids = withItems.map((row) => row.id ?? row.aliases?.[0]);
  const locators =
    ids.length <= 3 && ids.every(Boolean)
      ? ` (${ids.map((id) => sanitizeTerminalText(id ?? "")).join(", ")})`
      : "";
  return `${release} contains linked ${patches ? "patches" : "changes"} for ${ids.length}${hasPreview ? " more" : ""} ${ids.length === 1 ? "advisory" : "advisories"}${locators}.`;
}

/** Render evidence beside the finding without changing its assessment. */
export function containedChangeLines(
  changes: ProjectedContainedChanges | null | undefined,
  verbose: boolean,
  finding: Finding = {},
  { side, listedAdvisoryUrls }: TextContext = {},
): string[] {
  const lines: string[] = [];
  const items = changes?.items ?? [];
  const release = side ?? "Release";
  const singleItem = (item: CompactItem): string =>
    `${release} contains a linked change: ${itemText(item, finding)}.`;
  if (verbose) {
    // Sources that link the same change share one entry; a patch marking wins.
    const sameChange = new Map<string, CompactItem[]>();
    for (const item of items) {
      const key = `${item.kind}:${item.containedCommitSha}`;
      sameChange.set(key, [...(sameChange.get(key) ?? []), item]);
    }
    for (const group of sameChange.values()) {
      const head =
        group.find(({ referenceRole }) => referenceRole === "PATCH") ??
        group[0];
      if (!head) continue;
      const headSource = distinctSource(head.sourceId, finding);
      const otherSources = new Set(
        group
          .map(({ sourceId }) => distinctSource(sourceId, finding))
          .filter((source): source is string =>
            Boolean(source && source !== headSource),
          ),
      );
      lines.push(
        otherSources.size
          ? `${release} contains a linked change: ${itemText(head, finding)}; also linked by ${sanitizeTerminalText([...otherSources].join(", "))}.`
          : singleItem(head),
      );
      const links = new Map<string, string>();
      for (const item of group) {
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
      }
      for (const [url, label] of links) lines.push(`${label}: ${url}`);
    }
  } else {
    const byCommit = new Map<string, CompactItem>();
    for (const item of items) {
      const existing = byCommit.get(item.containedCommitSha);
      if (
        !existing ||
        (existing.referenceRole !== "PATCH" && item.referenceRole === "PATCH")
      )
        byCommit.set(item.containedCommitSha, item);
    }
    const unique = [...byCommit.values()];
    const [first] = unique;
    if (unique.length > 1) {
      const patches = unique.filter(
        ({ referenceRole }) => referenceRole === "PATCH",
      ).length;
      lines.push(
        `${release} contains ${unique.length} linked changes${patches ? `, ${patches} marked as patch` : ""}.`,
      );
    } else if (first) lines.push(singleItem(first));
  }
  if (verbose && changes?.openChecks?.length) {
    const subject = side ? `${side}: linked change` : "Linked change";
    lines.push(openCheckText(changes.openChecks, subject));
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
  return lines;
}

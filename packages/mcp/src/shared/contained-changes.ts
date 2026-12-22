import type { AdvisoryContainedChanges } from "@githits/core-internal";
import { isPublicationUrl } from "./advisory-publication-links.js";
import { sanitizeTerminalText, wrapTerminalProse } from "./terminal-text.js";
import { terminalWidth } from "./terminal-width.js";
import { formatAdvisoryAssessment } from "./vulnerability-assessment.js";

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

/** What a finding's assessment allows linked-change evidence to say. */
export type LinkedAssessment = "affected" | "settled" | "open";

/** Classify a finding the same way its advisory row labels it. */
export function linkedAssessment(
  status: string | undefined,
  affectsInspectedVersion: boolean | undefined,
): LinkedAssessment {
  const label = formatAdvisoryAssessment(status, affectsInspectedVersion);
  if (label === "affects this version") return "affected";
  return label === "non-affecting" ? "settled" : "open";
}

/** Package version whose source the backend inspected, e.g. `npm tar 7.5.1`. */
export function linkedRelease(
  registry: string,
  name: string,
  version: string,
): string {
  return sanitizeTerminalText(`${registry} ${name} ${version}`);
}

export interface LinkedChangeContext {
  /** Package version from {@link linkedRelease}. */
  release: string;
  verbose: boolean;
  assessment: LinkedAssessment;
  /** Advisory URLs the caller already prints for this finding. */
  listedAdvisoryUrls?: ReadonlySet<string>;
}

/** One linked-change sentence and the links that support it. */
export interface LinkedChangeRow {
  text: string;
  urls: string[];
}

const short = (sha: string): string => sanitizeTerminalText(sha.slice(0, 8));

function changeText(item: CompactItem): string {
  const contained = short(item.containedCommitSha);
  if (item.kind === "CHERRY_PICK")
    return `cherry-pick ${contained} of commit ${short(item.linkedCommitSha ?? item.containedCommitSha)}`;
  return item.kind === "MERGED_PULL"
    ? `pull request merge commit ${contained}`
    : `commit ${contained}`;
}

function joinList(values: readonly string[]): string {
  return values.length > 1
    ? `${values.slice(0, -1).join(", ")} and ${values.at(-1)}`
    : (values[0] ?? "");
}

/** Name who links the change; the finding itself reads as "the advisory". */
function sourceClause(group: readonly CompactItem[], finding: Finding): string {
  const name = ({ sourceId }: CompactItem): string =>
    sanitizeTerminalText(distinctSource(sourceId, finding) ?? "the advisory");
  const patch = [
    ...new Set(
      group.filter((item) => item.referenceRole === "PATCH").map(name),
    ),
  ];
  const other = [
    ...new Set(
      group
        .filter((item) => item.referenceRole !== "PATCH")
        .map(name)
        .filter((source) => !patch.includes(source)),
    ),
  ];
  return `which ${[
    patch.length &&
      `${joinList(patch)} ${patch.length > 1 ? "mark" : "marks"} as a patch`,
    other.length &&
      `${joinList(other)} ${other.length > 1 ? "reference" : "references"}`,
  ]
    .filter(Boolean)
    .join(" and ")}`;
}

const pendingChecks = new Set([
  "SOURCE_CHANGED",
  "MERGE_PENDING",
  "ANCESTRY_PENDING",
  "BACKPORT_PENDING",
]);

const manualActions = new Map([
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
  const question = `whether ${subject} contains the linked ${checks.length > 1 ? "changes" : "change"}`;
  const manual = [
    actions.size ? `Check ${[...actions].join(" and ")}.` : undefined,
    requestSeparate
      ? "Request this version separately to start verification."
      : undefined,
  ].filter(Boolean);
  return [
    pending
      ? `Still checking ${question}. Read again after ${retryAt ? sanitizeTerminalText(retryAt) : "the check finishes"}.`
      : undefined,
    manual.length ? `Not verified ${question}. ${manual.join(" ")}` : undefined,
  ]
    .filter(Boolean)
    .join(" ");
}

/**
 * Describe changes the inspected version's source contains. Compact output
 * keeps them only on open findings: beside a settled verdict a patch-marked
 * change reads as a fix it may not be. Verbose output keeps every observation
 * and states when the version still matches the advisory.
 */
export function linkedChangeRows(
  changes: ProjectedContainedChanges | null | undefined,
  finding: Finding,
  { release, verbose, assessment, listedAdvisoryUrls }: LinkedChangeContext,
): LinkedChangeRow[] {
  if (!changes || (!verbose && assessment !== "open")) return [];
  const sha = changes.inspectedCommitSha;
  const subject = `${release} source${sha ? ` (commit ${short(sha)})` : ""}`;
  // Sources that link the same change share one row.
  const groups = new Map<string, CompactItem[]>();
  for (const item of changes.items ?? []) {
    const key = `${item.kind}:${item.containedCommitSha}`;
    groups.set(key, [...(groups.get(key) ?? []), item]);
  }
  const sentence = (group: CompactItem[]): string => {
    const head =
      group.find(({ referenceRole }) => referenceRole === "PATCH") ?? group[0];
    return head
      ? `${subject} contains ${changeText(head)}, ${sourceClause(group, finding)}`
      : "";
  };
  if (!verbose) {
    const all = [...groups.values()];
    if (all.length === 1 && all[0])
      return [{ text: `${sentence(all[0])}.`, urls: [] }];
    if (!all.length) return [];
    const patches = all.filter((group) =>
      group.some(({ referenceRole }) => referenceRole === "PATCH"),
    ).length;
    return [
      {
        text: `${subject} contains ${all.length} linked changes${patches ? `, ${patches} marked as a patch` : ""}.`,
        urls: [],
      },
    ];
  }
  const contradiction =
    assessment === "affected"
      ? ", but this version still matches the advisory"
      : "";
  const rows = [...groups.values()].map((group) => {
    const urls = new Set<string>();
    for (const item of group)
      for (const url of [
        item.commitUrl,
        item.referenceUrl,
        item.backportUrl,
        item.sourceUrl && !listedAdvisoryUrls?.has(item.sourceUrl)
          ? item.sourceUrl
          : undefined,
      ])
        if (url && isPublicationUrl(url)) urls.add(url);
    return { text: `${sentence(group)}${contradiction}.`, urls: [...urls] };
  });
  const checks = changes.openChecks ?? [];
  if (checks.length)
    rows.push({
      text: openCheckText(checks, subject),
      urls: [
        ...new Set(
          checks.flatMap(({ referenceUrl }) =>
            referenceUrl && isPublicationUrl(referenceUrl)
              ? [referenceUrl]
              : [],
          ),
        ),
      ],
    });
  return rows;
}

/**
 * Lay out rows as detail rows: `prefix` holds the label, and wrapped text and
 * each link hang under the value column.
 */
export function linkedChangeDetailLines(
  rows: readonly LinkedChangeRow[],
  prefix: string,
  width: number,
): string[] {
  const hang = " ".repeat(terminalWidth(prefix));
  return rows.flatMap(({ text, urls }) => {
    const [first = "", ...rest] = wrapTerminalProse(
      `${hang}${text}`,
      width,
      hang,
    );
    return [
      `${prefix}${first.slice(hang.length)}`,
      ...rest,
      ...urls.map((url) => `${hang}${url}`),
    ];
  });
}

import type {
  VulnerabilityAnalysisCheck,
  VulnerabilityClaim,
  VulnerabilityConflict,
  VulnerabilityFindingAnalysis,
} from "@githits/core-internal";
import { isPublicationUrl } from "./advisory-publication-links.js";
import { sanitizeTerminalText, wrapTerminalProse } from "./terminal-text.js";
import { terminalWidth } from "./terminal-width.js";

/**
 * Text rendering of the backend's per-finding analysis. The backend decides
 * what the evidence means; this module only chooses how much of that
 * conclusion each view shows and names every source it repeats.
 */

/**
 * The analysis as JSON and text consume it: null fields and empty lists are
 * omitted, so a finding whose sources agree carries no `conflicts`.
 */
export type ProjectedFindingAnalysis = Omit<
  VulnerabilityFindingAnalysis,
  "conflicts" | "openChecks"
> &
  Partial<Pick<VulnerabilityFindingAnalysis, "conflicts" | "openChecks">>;

/** Drop null fields and empty lists; every value the backend sent is kept. */
export function normaliseFindingAnalysis(
  analysis: VulnerabilityFindingAnalysis | null | undefined,
): ProjectedFindingAnalysis | undefined {
  if (!analysis) return undefined;
  return JSON.parse(
    JSON.stringify(analysis, (_key, value) =>
      value === null || (Array.isArray(value) && !value.length)
        ? undefined
        : value,
    ),
  );
}

/** One labelled detail row; `items` hang under it as a bullet list. */
export interface FindingAnalysisRow {
  label: "analysis" | "conflict" | "check";
  text: string;
  urls: string[];
  items?: { text: string; urls: string[] }[];
}

export interface FindingAnalysisContext {
  verbose: boolean;
  /** The backend failed to read this finding's analysis. */
  unavailable?: boolean;
  /** URLs the finding block already prints, such as advisory publications. */
  listedUrls?: ReadonlySet<string>;
}

const clean = (value: string): string =>
  sanitizeTerminalText(value.replace(/\s+/g, " ")).trim();

const short = (sha: string): string => clean(sha.slice(0, 8));

const sentence = (value: string): string => {
  const text = clean(value);
  return !text || /[.!?]$/.test(text) ? text : `${text}.`;
};

const joinList = (values: readonly string[]): string =>
  values.length > 1
    ? `${values.slice(0, -1).join(", ")} and ${values.at(-1)}`
    : (values[0] ?? "");

/** The inspected subject, e.g. `package version 7.5.1 at source commit 64728e88`. */
function subject(analysis: ProjectedFindingAnalysis): string {
  const version = analysis.packageVersion
    ? `package version ${clean(analysis.packageVersion)}`
    : "this package version";
  return analysis.sourceCommitSha
    ? `${version} at source commit ${short(analysis.sourceCommitSha)}`
    : version;
}

function sourceName(analysis: ProjectedFindingAnalysis): string {
  return analysis.sourceCommitSha
    ? `source commit ${short(analysis.sourceCommitSha)}`
    : "the package version's source";
}

const implied: Record<string, string> = {
  AFFECTED: "affected",
  NON_AFFECTING: "not affected",
};

/** UNVERIFIED stays quiet: the boundary fact is missing, not contradicted. */
const fixChecks: Record<string, string> = {
  CONSISTENT: "consistent with the fix boundary",
  RULED_OUT: "ruled out as the fix",
};

/** What a claim states, in the source's own range spelling. */
function claimEvidence(
  claim: VulnerabilityClaim,
  analysis: ProjectedFindingAnalysis,
): string {
  const range = claim.versionRange ? clean(claim.versionRange) : undefined;
  const commit = claim.commitSha ? short(claim.commitSha) : undefined;
  switch (claim.kind) {
    case "AFFECTED_VERSIONS":
      // "says affected: range R" already names the verdict.
      return range
        ? `${implied[claim.implies] ? "range" : "affected range"} ${range}`
        : "affected versions";
    case "FIXED_VERSION":
      return range ? `fixed in ${range}` : "fixed version";
    case "AFFECTED_COMMITS":
      return commit ? `affected commit ${commit}` : "affected commits";
  }
  const name =
    claim.kind === "FIX_COMMIT"
      ? "fix commit"
      : claim.kind === "LINKED_COMMIT"
        ? "linked commit"
        : clean(claim.kind.replaceAll("_", " ").toLowerCase());
  const source = sourceName(analysis);
  const contained =
    claim.containedInSource === true
      ? claim.containedCommitSha && claim.containedCommitSha !== claim.commitSha
        ? `in ${source} as cherry-pick ${short(claim.containedCommitSha)}`
        : `in ${source}`
      : claim.containedInSource === false
        ? `not in ${source}`
        : undefined;
  return [
    [name, commit ?? range].filter(Boolean).join(" "),
    claim.fixCheck ? (fixChecks[claim.fixCheck] ?? undefined) : undefined,
    contained,
  ]
    .filter(Boolean)
    .join(", ");
}

/** Who made a claim. Verbose names the origin; compact flags only derived ones. */
function claimSource(claim: VulnerabilityClaim, verbose: boolean): string {
  const origin =
    claim.origin === "DERIVED"
      ? ", derived"
      : verbose && claim.origin === "PUBLISHED"
        ? ", published"
        : "";
  return `${clean(claim.sourceId)} (${clean(claim.sourcePublisher)}${origin})`;
}

function claimHead(claim: VulnerabilityClaim, verbose: boolean): string {
  const verdict = implied[claim.implies];
  return `${claimSource(claim, verbose)}${verdict ? ` says ${verdict}` : ""}`;
}

/** Compact names the deciding claim; verbose marks it in the claim list. */
function decision(
  conflict: VulnerabilityConflict,
  analysis: ProjectedFindingAnalysis,
  verbose: boolean,
): string {
  const reason = sentence(conflict.reason);
  if (!conflict.decidedByClaimId) return `Not settled. ${reason}`;
  const decider = conflict.claims.find(
    ({ id }) => id === conflict.decidedByClaimId,
  );
  return verbose || !decider
    ? reason
    : `Decided by ${claimSource(decider, false)} ${claimEvidence(decider, analysis)}. ${reason}`;
}

/** Compact: one sentence that names each source once with what it says. */
function compactConflict(
  conflict: VulnerabilityConflict,
  analysis: ProjectedFindingAnalysis,
): FindingAnalysisRow {
  const groups = new Map<string, Set<string>>();
  for (const claim of conflict.claims) {
    const head = claimHead(claim, false);
    const said = groups.get(head) ?? new Set<string>();
    said.add(claimEvidence(claim, analysis));
    groups.set(head, said);
  }
  const claims = [...groups].map(
    ([head, said]) => `${head}: ${[...said].join(", ")}`,
  );
  return {
    label: "conflict",
    text: `${claims.join("; ")}. ${decision(conflict, analysis, false)}`,
    urls: [],
  };
}

/** Verbose: every claim with its origin, what it says, and links to check it. */
function verboseConflict(
  conflict: VulnerabilityConflict,
  analysis: ProjectedFindingAnalysis,
  printed: Set<string>,
): FindingAnalysisRow {
  const link = (url: string | null | undefined): string[] => {
    if (!url || printed.has(url) || !isPublicationUrl(url)) return [];
    printed.add(url);
    return [url];
  };
  const items: { text: string; urls: string[] }[] = [];
  const seen = new Set<string>();
  for (const claim of conflict.claims) {
    const decided = claim.id && claim.id === conflict.decidedByClaimId;
    const text = `${claimHead(claim, true)}: ${claimEvidence(claim, analysis)}${decided ? " [decided]" : ""}`;
    if (seen.has(text)) continue;
    seen.add(text);
    items.push({
      text,
      urls: [
        ...link(claim.commitUrl),
        ...link(claim.containedCommitUrl),
        ...link(claim.backportUrl),
        ...link(claim.sourceUrl),
      ],
    });
  }
  return {
    label: "conflict",
    text: decision(conflict, analysis, true),
    urls: [],
    items,
  };
}

const pendingChecks = new Set([
  "SOURCE_CHANGED",
  "MERGE_PENDING",
  "ANCESTRY_PENDING",
  "BACKPORT_PENDING",
]);

const manualActions = new Map([
  ["RELEASE_COMMIT_UNKNOWN", "which commit the package version was built from"],
  ["REPOSITORY_CHANGED", "the repository address and owner"],
  ["LINKED_CHANGE_UNREADABLE", "the linked pull request"],
  [
    "MERGE_UNVERIFIED",
    "the pull request's access, merge status and destination",
  ],
  ["ANCESTRY_UNCHECKED", "the linked commit against the source commit"],
  [
    "PROVIDER_UNSUPPORTED",
    "the linked commit against the source commit locally",
  ],
  ["BACKPORT_UNCHECKED", "the maintenance history for a backport"],
  ["RELEASE_LINE_UNKNOWN", "the release tag and the previous stable tag"],
  ["FIRST_RELEASE", "the release history"],
  ["HISTORY_TIMEOUT", "the release history for a backport"],
  ["AMBIGUOUS_MATCH", "the candidate changes in the release history"],
  ["BACKPORT_LIMIT_REACHED", "the release history for a backport"],
  ["LIMIT_REACHED", "the linked change in the release history"],
]);

const isPending = (check: VulnerabilityAnalysisCheck): boolean =>
  !!check.retryAt || pendingChecks.has(check.code);

function latest(checks: readonly VulnerabilityAnalysisCheck[]): string {
  let retryAt: string | undefined;
  for (const check of checks)
    if (
      check.retryAt &&
      (!retryAt || Date.parse(check.retryAt) > Date.parse(retryAt))
    )
      retryAt = check.retryAt;
  return retryAt ? clean(retryAt) : "the check finishes";
}

/** Verbose: one row per linked change, merging sources that share a check. */
function verboseChecks(
  analysis: ProjectedFindingAnalysis,
  printed: Set<string>,
): FindingAnalysisRow[] {
  const groups = new Map<string, VulnerabilityAnalysisCheck[]>();
  for (const check of analysis.openChecks ?? []) {
    const key = `${check.code}|${check.linkedCommitSha ?? check.referenceUrl ?? ""}`;
    groups.set(key, [...(groups.get(key) ?? []), check]);
  }
  const about = subject(analysis);
  return [...groups.values()].flatMap((group) => {
    const [check] = group;
    if (!check) return [];
    const reference = check.referenceUrl ?? undefined;
    const what = check.linkedCommitSha
      ? `linked commit ${short(check.linkedCommitSha)}`
      : reference && /\/pulls?\/\d+/.test(reference)
        ? "the linked pull request"
        : "the linked change";
    const sources = [
      ...new Set(group.flatMap(({ sourceId }) => (sourceId ? [sourceId] : []))),
    ].map(clean);
    const by = sources.length ? ` (linked by ${joinList(sources)})` : "";
    const text =
      check.code === "PULL_NOT_MERGED"
        ? `${what[0]?.toUpperCase()}${what.slice(1)}${by} was closed without merging. Look for the replacement change in the advisory's other references.`
        : isPending(check)
          ? `Still checking whether ${about} contains ${what}${by}. Read again after ${latest(group)}.`
          : check.code === "CHECK_NOT_REQUESTED"
            ? `Not checked whether ${about} contains ${what}${by}. Request this package version on its own to start the check.`
            : `Not verified whether ${about} contains ${what}${by}. Check ${manualActions.get(check.code) ?? "the linked change in the release history"}.`;
    const urls =
      reference && !printed.has(reference) && isPublicationUrl(reference)
        ? [reference]
        : [];
    for (const url of urls) printed.add(url);
    return [{ label: "check" as const, text, urls }];
  });
}

/** Compact: one sentence; terminal unmerged pull requests are omitted. */
function compactChecks(
  analysis: ProjectedFindingAnalysis,
): FindingAnalysisRow[] {
  const checks = (analysis.openChecks ?? []).filter(
    ({ code }) => code !== "PULL_NOT_MERGED",
  );
  if (!checks.length) return [];
  const pending = checks.filter(isPending);
  const manual = checks.length - pending.length;
  const about = subject(analysis);
  const changes = (count: number): string =>
    count > 1 ? `${count} linked changes` : "a linked change";
  return [
    {
      label: "check",
      text: [
        pending.length
          ? `Still checking whether ${about} contains ${changes(pending.length)}. Read again after ${latest(pending)}.`
          : undefined,
        manual
          ? `Not verified whether ${about} contains ${changes(manual)}; verbose output lists the checks.`
          : undefined,
      ]
        .filter(Boolean)
        .join(" "),
      urls: [],
    },
  ];
}

/** Reason codes whose sentence only restates the plain range verdict. */
const plainReasons = new Set(["SOURCES_AGREE", "EVIDENCE_INCOMPLETE"]);

/**
 * Rows for one finding. Compact shows the analysis only where it changes what
 * the reader does: a conclusion the plain range verdict would not give, a
 * contained fix, or an unresolved conflict, with checks that could settle an
 * unresolved result. Ruled-out and unverified links, unmerged pull requests
 * and partial containment stay out. Verbose shows every reason that is not
 * the plain verdict, each conflict with all its claims, and every open check.
 */
export function findingAnalysisRows(
  analysis: ProjectedFindingAnalysis | null | undefined,
  { verbose, unavailable, listedUrls }: FindingAnalysisContext,
): FindingAnalysisRow[] {
  // The verdict above stands without its explanation; only verbose says so.
  if (!analysis)
    return verbose && unavailable
      ? [
          {
            label: "analysis",
            text: "Unavailable for this finding; read the report again later.",
            urls: [],
          },
        ]
      : [];
  const unresolved = (analysis.conflicts ?? []).some(
    ({ decidedByClaimId }) => !decidedByClaimId,
  );
  const reason: FindingAnalysisRow = {
    label: "analysis",
    text: sentence(analysis.reason),
    urls: [],
  };
  if (verbose) {
    const printed = new Set(listedUrls);
    return [
      ...(plainReasons.has(analysis.reasonCode) ? [] : [reason]),
      ...(analysis.conflicts ?? []).map((conflict) =>
        verboseConflict(conflict, analysis, printed),
      ),
      ...verboseChecks(analysis, printed),
    ];
  }
  const changesVerdict =
    unresolved ||
    analysis.reasonCode === "FIX_COMMIT_CONTAINED" ||
    (analysis.conclusion !== "AFFECTED" &&
      !plainReasons.has(analysis.reasonCode));
  return [
    ...(changesVerdict
      ? [
          reason,
          ...(analysis.conflicts ?? []).map((conflict) =>
            compactConflict(conflict, analysis),
          ),
        ]
      : []),
    // Only an unresolved result can still change when a check completes.
    ...(unresolved || analysis.conclusion === "UNRESOLVED"
      ? compactChecks(analysis)
      : []),
  ];
}

/**
 * Lay rows out as finding detail rows: `prefix(label)` holds the label;
 * wrapped text, links and bulleted items hang under the value column.
 */
export function findingAnalysisLines(
  rows: readonly FindingAnalysisRow[],
  prefix: (label: string) => string,
  width: number,
): string[] {
  return rows.flatMap(({ label, text, urls, items }) => {
    const head = prefix(label);
    const hang = " ".repeat(terminalWidth(head));
    const [first = "", ...rest] = wrapTerminalProse(
      `${hang}${text}`,
      width,
      hang,
    );
    return [
      `${head}${first.slice(hang.length)}`,
      ...rest,
      ...urls.map((url) => `${hang}${url}`),
      ...(items ?? []).flatMap((item) => [
        ...wrapTerminalProse(`${hang}- ${item.text}`, width, `${hang}  `),
        ...item.urls.map((url) => `${hang}  ${url}`),
      ]),
    ];
  });
}

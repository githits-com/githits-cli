import type {
  VulnerabilityAnalysisCheck,
  VulnerabilityClaim,
  VulnerabilityConflict,
  VulnerabilityFindingAnalysis,
} from "@githits/core-internal";
import {
  isPublicationUrl,
  publisherName,
} from "./advisory-publication-links.js";
import { sanitizeTerminalText, wrapTerminalProse } from "./terminal-text.js";
import { terminalWidth } from "./terminal-width.js";

/**
 * Text rendering of the backend's per-finding analysis. The backend decides
 * what the evidence means; this module only chooses how much of that
 * conclusion each view shows and names every source it repeats.
 */

/**
 * The analysis as JSON and text consume it. Full JSON carries it exactly as
 * the backend returned it; compact JSON omits null fields and empty lists, so
 * a finding whose sources agree carries no `conflicts` there.
 */
export type ProjectedFindingAnalysis = Omit<
  VulnerabilityFindingAnalysis,
  "conflicts" | "openChecks"
> &
  Partial<Pick<VulnerabilityFindingAnalysis, "conflicts" | "openChecks">>;

/** Compact JSON: drop null fields and empty lists; every other value is kept. */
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
  CONSISTENT: "Consistent with the fix boundary",
  RULED_OUT: "Ruled out as the fix",
};

/**
 * The backend's statement, then the fix check and containment it does not
 * state, e.g. `Names commit 5330eb04 as a fix. Ruled out as the fix, in
 * source commit 64728e88.`
 */
function claimText(
  claim: VulnerabilityClaim,
  analysis: ProjectedFindingAnalysis,
): string {
  const source = sourceName(analysis);
  const contained =
    claim.containedInSource === true
      ? claim.containedCommitSha && claim.containedCommitSha !== claim.commitSha
        ? `in ${source} as cherry-pick ${short(claim.containedCommitSha)}`
        : `in ${source}`
      : claim.containedInSource === false
        ? `not in ${source}`
        : undefined;
  const facts = [
    claim.fixCheck ? fixChecks[claim.fixCheck] : undefined,
    contained,
  ].filter((fact): fact is string => !!fact);
  const statement = sentence(claim.statement);
  if (!facts.length) return statement;
  const detail = facts.join(", ");
  return `${statement} ${detail[0]?.toUpperCase()}${detail.slice(1)}.`;
}

/** Who made a claim. Verbose names the origin; compact flags only derived ones. */
function claimSource(claim: VulnerabilityClaim, verbose: boolean): string {
  const origin =
    claim.origin === "DERIVED"
      ? ", derived"
      : verbose && claim.origin === "PUBLISHED"
        ? ", published"
        : "";
  return `${clean(claim.sourceId)} (${publisherName(claim.sourcePublisher)}${origin})`;
}

function claimHead(claim: VulnerabilityClaim, verbose: boolean): string {
  const verdict = implied[claim.implies];
  return `${claimSource(claim, verbose)}${verdict ? ` says ${verdict}` : ""}`;
}

/**
 * Whether `text` already says `phrase` as whole words. A final period is
 * ignored, so "GitHits follows the patch." is found in "GitHits follows the
 * patch and reports ...".
 */
function repeats(text: string, phrase: string): boolean {
  const said = clean(phrase).replace(/[.!?]+$/, "");
  if (!said) return true;
  const haystack = clean(text);
  const boundary = (char: string | undefined) => !char || /\W/.test(char);
  for (
    let at = haystack.indexOf(said);
    at >= 0;
    at = haystack.indexOf(said, at + 1)
  )
    if (boundary(haystack[at - 1]) && boundary(haystack[at + said.length]))
      return true;
  return false;
}

/**
 * The conflict's reason; an undecided conflict says so first. Text omits a
 * reason the finding's own reason already contains. This only removes a
 * repeated sentence from the display; nothing else matches on prose.
 */
function decision(
  conflict: VulnerabilityConflict,
  analysis: ProjectedFindingAnalysis,
): string {
  const reason = repeats(analysis.reason, conflict.reason)
    ? ""
    : sentence(conflict.reason);
  if (conflict.decidedByClaimId) return reason;
  return reason ? `Not settled. ${reason}` : "Not settled.";
}

/**
 * Compact: each source once with its verdict, the decider marked, then the
 * decision. The finding's reason already says what a decided conflict's
 * sources claim, so only an undecided conflict repeats their statements.
 */
function compactConflict(
  conflict: VulnerabilityConflict,
  analysis: ProjectedFindingAnalysis,
): FindingAnalysisRow {
  const decided = !!conflict.decidedByClaimId;
  const groups = new Map<string, Set<string>>();
  for (const claim of conflict.claims) {
    const head = `${claimHead(claim, false)}${claim.id === conflict.decidedByClaimId ? " [decided]" : ""}`;
    const said = groups.get(head) ?? new Set<string>();
    if (!decided) said.add(claimText(claim, analysis));
    groups.set(head, said);
  }
  const claims = [...groups].map(([head, said]) =>
    said.size ? `${head}: ${[...said].join(" ")}` : head,
  );
  return {
    label: "conflict",
    text: [
      decided ? `${claims.join("; ")}.` : claims.join(" "),
      decision(conflict, analysis),
    ]
      .filter(Boolean)
      .join(" "),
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
  return {
    label: "conflict",
    text: decision(conflict, analysis),
    urls: [],
    items: conflict.claims.map((claim) => ({
      text: `${claimHead(claim, true)}: ${claimText(claim, analysis)}${claim.id === conflict.decidedByClaimId ? " [decided]" : ""}`,
      urls: [
        ...link(claim.commitUrl),
        ...link(claim.containedCommitUrl),
        ...link(claim.backportUrl),
        ...link(claim.sourceUrl),
      ],
    })),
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

/** Verbose: one row per check, naming every original that links the change. */
function verboseChecks(
  analysis: ProjectedFindingAnalysis,
  printed: Set<string>,
): FindingAnalysisRow[] {
  const about = subject(analysis);
  return (analysis.openChecks ?? []).map((check) => {
    const reference = check.referenceUrl ?? undefined;
    const what = check.linkedCommitSha
      ? `linked commit ${short(check.linkedCommitSha)}`
      : reference && /\/pulls?\/\d+/.test(reference)
        ? "the linked pull request"
        : "the linked change";
    // Two publishers can carry the same advisory ID; each is a distinct source.
    const sources = [
      ...new Set(
        (check.sources ?? []).map(
          ({ sourceId, sourcePublisher }) =>
            `${clean(sourceId)} (${publisherName(sourcePublisher)})`,
        ),
      ),
    ];
    const by = sources.length ? `, cited by ${joinList(sources)}` : "";
    const text =
      check.code === "PULL_NOT_MERGED"
        ? `${what[0]?.toUpperCase()}${what.slice(1)}${by}${by ? "," : ""} was closed without merging. Look for the replacement change in the advisory's other references.`
        : isPending(check)
          ? `Still checking whether ${about} contains ${what}${by}. Read again after ${latest([check])}.`
          : check.code === "CHECK_NOT_REQUESTED"
            ? `Not checked whether ${about} contains ${what}${by}. Request this package version on its own to start the check.`
            : `Not verified whether ${about} contains ${what}${by}. Check ${manualActions.get(check.code) ?? "the linked change in the release history"}.`;
    const urls =
      reference && !printed.has(reference) && isPublicationUrl(reference)
        ? [reference]
        : [];
    for (const url of urls) printed.add(url);
    return { label: "check" as const, text, urls };
  });
}

/**
 * Compact: one row that names the subject once and says, per kind of open
 * check, what is unknown and what to do. An unmerged pull request is not a
 * containment question, so it is described on its own and never counted as
 * a manual check.
 */
function compactChecks(
  analysis: ProjectedFindingAnalysis,
): FindingAnalysisRow[] {
  const checks = analysis.openChecks ?? [];
  if (!checks.length) return [];
  const count = (test: (check: VulnerabilityAnalysisCheck) => boolean) =>
    checks.filter(test).length;
  const pending = checks.filter(isPending);
  const unmerged = count((c) => c.code === "PULL_NOT_MERGED");
  const unrequested = count(
    (c) => !isPending(c) && c.code === "CHECK_NOT_REQUESTED",
  );
  const manual = checks.length - pending.length - unmerged - unrequested;
  const changes = (n: number): string =>
    n > 1 ? `${n} linked changes` : "a linked change";
  const more = (n: number, verb: [string, string]): string =>
    `${n} more linked ${n > 1 ? `changes ${verb[1]}` : `change ${verb[0]}`}`;
  const parts: string[] = [];
  let named = false;
  const about = (): string => {
    named = true;
    return subject(analysis);
  };
  if (pending.length)
    parts.push(
      `Still checking whether ${about()} contains ${changes(pending.length)}. Read again after ${latest(pending)}.`,
    );
  if (manual)
    parts.push(
      named
        ? `${more(manual, ["needs", "need"])} a manual check.`
        : `Not verified whether ${about()} contains ${changes(manual)}.`,
    );
  if (unrequested)
    parts.push(
      named
        ? `${more(unrequested, ["was", "were"])} not checked; request this package version on its own to start the check.`
        : `Not checked whether ${about()} contains ${changes(unrequested)}; request this package version on its own to start the check.`,
    );
  if (unmerged)
    parts.push(
      `${unmerged > 1 ? `${unmerged} linked pull requests were` : "A linked pull request was"} closed without merging and no replacement change has been found; the fix may have landed another way.`,
    );
  if (manual || unmerged) parts.push("Verbose output lists the checks.");
  return [{ label: "check", text: parts.join(" "), urls: [] }];
}

/** Reason codes whose sentence only restates the plain range verdict. */
const plainReasons = new Set(["SOURCES_AGREE", "EVIDENCE_INCOMPLETE"]);

/**
 * Rows for one finding. Compact shows the analysis only where it changes what
 * the reader does: a conclusion the plain range verdict would not give, a
 * contained fix, or an unresolved conflict, plus the open checks, which the
 * backend limits to those that can change the result. Ruled-out links and
 * partial containment stay out. Verbose shows every reason that is not the
 * plain verdict, each conflict with its claims, and every open check.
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
    // The backend lists only checks that can change applicability or
    // settle an undecided conflict.
    ...compactChecks(analysis),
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
      `${head}${first.slice(hang.length)}`.trimEnd(),
      ...rest,
      ...urls.map((url) => `${hang}${url}`),
      ...(items ?? []).flatMap((item) => [
        ...wrapTerminalProse(`${hang}- ${item.text}`, width, `${hang}  `),
        ...item.urls.map((url) => `${hang}  ${url}`),
      ]),
    ];
  });
}

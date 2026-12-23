import type { VulnerabilityCoverageGap } from "@githits/core-internal";
import { quoteCliArg } from "./shell-quote.js";
import { sanitizeTerminalText } from "./terminal-text.js";

type GapGuidance = Omit<
  VulnerabilityCoverageGap,
  "check" | "advisoryId" | "retryAt"
> & { advisoryId?: string | null; retryAt?: string | null };

/**
 * CLI lookup for advisory IDs named by unresolved checks. MCP has no
 * advisory lookup tool, so MCP callers pass no lookup.
 */
export function advisoryLookupCommand(ids: readonly string[]): string {
  const separator = ids.some((id) => id.startsWith("-")) ? "-- " : "";
  return `githits vulns ${separator}${ids.map(quoteCliArg).join(" ")}`;
}

/**
 * A separate row keeps the command whole on wide terminals. Compact rows name
 * at most `limit` advisories; a note after the command, not inside it, says
 * where the rest are, so the command stays whole and pastes as typed.
 */
function lookupLines(
  ids: readonly string[],
  lookup: boolean,
  indent: string,
  limit = Number.POSITIVE_INFINITY,
): string[] {
  if (!lookup || !ids.length) return [];
  const shown = ids.slice(0, limit);
  const hidden = ids.length - shown.length;
  return [
    `${indent}Details: ${advisoryLookupCommand(shown)}`,
    ...(hidden > 0
      ? [
          `${indent}${hidden} ${hidden === 1 ? "advisory" : "advisories"} not shown; --verbose lists all ${ids.length}.`,
        ]
      : []),
  ];
}

export function formatVerboseCoverageGaps(
  gaps: readonly GapGuidance[],
  lookup = false,
): string[] {
  return gaps.flatMap((gap) => [
    `${gap.reason.toLowerCase()}: ${gap.advisoryId && !gap.message.includes(gap.advisoryId) ? `${gap.advisoryId}. ` : ""}${gap.message} ${gap.nextStep}`,
    ...(gap.retryAt ? [`Scheduled retry: ${gap.retryAt}`] : []),
    ...lookupLines(gap.advisoryId ? [gap.advisoryId] : [], lookup, ""),
  ]);
}

export const COMPACT_ADVISORY_ID_LIMIT = 3;
export function formatAdvisoryIds(ids: readonly string[]): string {
  const list = ids
    .slice(0, COMPACT_ADVISORY_ID_LIMIT)
    .map(sanitizeTerminalText)
    .join(", ");
  const hidden = ids.length - COMPACT_ADVISORY_ID_LIMIT;
  return hidden > 0 ? `${list} +${hidden} more` : list;
}

type GapWording = { condition: string } & (
  | { check: string }
  | { nextStep: string }
);

const COMPACT_GAP_WORDING = new Map<string, GapWording>([
  [
    "diverged_git_fix_boundary",
    {
      condition: "fix status uncertain",
      check: "affected releases or patch history",
    },
  ],
  [
    "invalid_range",
    {
      condition: "affected versions unclear",
      check: "the publisher's release ranges",
    },
  ],
  [
    "exact_publisher_unproved",
    {
      condition: "repository identity unverified",
      nextStep: "Retry when it is available.",
    },
  ],
  [
    "publisher_coverage_limited",
    {
      condition: "only selected port advisories covered",
      check: "the recipe and patches with the port maintainer",
    },
  ],
  [
    "missing_recipe_source",
    {
      condition: "upstream commit unverified",
      check: "the publisher's source declaration",
    },
  ],
  [
    "source_unavailable",
    {
      condition: "release source unavailable",
      check: "the package and maintainer advisories",
    },
  ],
  [
    "related_component_unproved",
    {
      condition: "component inclusion unverified",
      check: "the shipped files and patches",
    },
  ],
]);

export function formatCompactCoverageGaps(
  gaps: readonly GapGuidance[],
  lookup = false,
): string[] {
  const byAdvisory = new Map<string, GapGuidance[]>();
  const reportWide = new Set<string>();
  let advisoryChecks = 0;
  for (const gap of gaps) {
    if (!gap.advisoryId) {
      reportWide.add(formatGapGuidance([gap]));
      continue;
    }
    advisoryChecks += 1;
    const checks = byAdvisory.get(gap.advisoryId) ?? [];
    checks.push(gap);
    byAdvisory.set(gap.advisoryId, checks);
  }
  const lines =
    advisoryChecks > 0
      ? [
          `${advisoryChecks} unresolved advisory ${advisoryChecks === 1 ? "check" : "checks"}`,
        ]
      : [];
  const byGuidance = new Map<string, string[]>();
  const advisories = [...byAdvisory].sort(([left], [right]) =>
    left < right ? -1 : left > right ? 1 : 0,
  );
  for (const [id, gaps] of advisories) {
    const guidance = formatGapGuidance(gaps);
    const ids = byGuidance.get(guidance) ?? [];
    ids.push(id);
    byGuidance.set(guidance, ids);
  }
  for (const [guidance, ids] of byGuidance) {
    if (lookup) {
      // The lookup row after the guidance is the only place the IDs appear.
      lines.push(
        `  ${guidance}`,
        ...lookupLines(ids, lookup, "  ", COMPACT_ADVISORY_ID_LIMIT),
      );
      continue;
    }
    const list = formatAdvisoryIds(ids);
    const label =
      ids.length > COMPACT_ADVISORY_ID_LIMIT ? `${ids.length} (${list})` : list;
    lines.push(`  ${label}: ${guidance}`);
  }
  return lines.concat([...reportWide].sort());
}

function compactGapMessage(gap: GapGuidance): string {
  const { advisoryId, message } = gap;
  if (!advisoryId) return message;
  // Bundled Git checks share a reason code but carry the specific causes in prose.
  if (gap.reason.toLowerCase() === "bundled_git_scope_unresolved") {
    const current = `GitHits could not tell whether ${advisoryId} affects the bundled code. `;
    if (message.startsWith(current)) {
      return `Bundled code match unresolved. ${message.slice(current.length)}`;
    }
    const prefix = `The retained repository assessment for ${advisoryId} did not settle the shipped source (`;
    if (message.startsWith(prefix) && message.endsWith(").")) {
      const causes = message.slice(prefix.length, -2);
      return `Bundled code match unresolved (${causes}).`;
    }
  }
  const prefix = `${advisoryId} — `;
  return message.startsWith(prefix) ? message.slice(prefix.length) : message;
}

function compactRetryTime(value: string): string | undefined {
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return undefined;
  // Date.parse drops microseconds, so 00.000001 seconds can look exactly on the minute.
  const minute = 60_000;
  const onMinute = ms % minute === 0 && !/\.\d*[1-9]/.test(value);
  const retry = onMinute ? ms : (Math.floor(ms / minute) + 1) * minute;
  return new Date(retry).toISOString().slice(0, 16).replace("T", " ");
}

function formatGapGuidance(gaps: readonly GapGuidance[]): string {
  const conditions = new Set<string>();
  const checks = new Set<string>();
  const steps = new Set<string>();
  const details = new Set<string>();
  const ordered = [...gaps].sort((a, b) =>
    a.reason < b.reason ? -1 : a.reason > b.reason ? 1 : 0,
  );
  for (const gap of ordered) {
    const known = COMPACT_GAP_WORDING.get(gap.reason.toLowerCase());
    const retry = gap.retryAt && compactRetryTime(gap.retryAt);
    if (known && !retry) {
      conditions.add(known.condition);
      if ("check" in known) checks.add(known.check);
      else steps.add(known.nextStep);
      continue;
    }
    const guidance = known
      ? `${coverageConditionSentence(known.condition)} ${"check" in known ? `Check ${known.check}.` : known.nextStep}`
      : sanitizeTerminalText(
          `${compactGapMessage(gap)} ${gap.nextStep}`.replace(/\s+/g, " "),
        ).trim();
    details.add(
      retry
        ? `${guidance.replace(/\.$/, "")} (retry after ${retry} UTC).`
        : guidance,
    );
  }
  return [
    ...(conditions.size
      ? [coverageConditionSentence(joinGapPhrases(conditions))]
      : []),
    ...(checks.size ? [`Check ${joinGapPhrases(checks)}.`] : []),
    ...steps,
    ...[...details].sort(),
  ].join(" ");
}

function coverageConditionSentence(condition: string): string {
  return `${condition.charAt(0).toUpperCase()}${condition.slice(1)}.`;
}

function joinGapPhrases(phrases: ReadonlySet<string>): string {
  const items = [...phrases];
  if (items.length < 2) return items.join("");
  return `${items.slice(0, -1).join(", ")}${items.length > 2 ? "," : ""} and ${items.at(-1)}`;
}

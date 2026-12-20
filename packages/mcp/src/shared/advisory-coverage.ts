import type { VulnerabilityCoverageGap } from "@githits/core-internal";
import { sanitizeTerminalText } from "./terminal-text.js";

type GapGuidance = Omit<VulnerabilityCoverageGap, "check">;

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
    const list = formatAdvisoryIds(ids);
    const label =
      ids.length > COMPACT_ADVISORY_ID_LIMIT ? `${ids.length} (${list})` : list;
    lines.push(`  ${label}: ${guidance}`);
  }
  return lines.concat([...reportWide].sort());
}

const BUNDLED_SCOPE_REASONS = [
  [
    "The advisory does not give a usable range of commits",
    "no usable commit range",
  ],
  [
    "GitHits could not establish an affected version range from the source",
    "no affected range",
  ],
  [
    "GitHits cannot check the repository named in the advisory",
    "repository not checkable",
  ],
] as const;
const BUNDLED_SCOPE_RECOVERY =
  "Check the publisher's affected releases for this component version.";

/** Summarize permanent, named component groups. Group counts can share IDs. */
export function compactBundledScopeGaps(
  gaps: readonly VulnerabilityCoverageGap[],
  verboseFlag: string,
): { lines: string[]; remaining: VulnerabilityCoverageGap[] } {
  const groups = new Map<string, { count: number; causes: Set<string> }>();
  const remaining: VulnerabilityCoverageGap[] = [];
  for (const gap of gaps) {
    const named =
      gap.check === "shipped_components" &&
      gap.reason === "bundled_git_scope_unresolved" &&
      !gap.advisoryId &&
      !gap.retryAt &&
      gap.nextStep === BUNDLED_SCOPE_RECOVERY
        ? /^\d+ unresolved (.+?) advisories \(.*?\)\. (.+)$/s.exec(gap.message)
        : null;
    const [, component, detail] = named ?? [];
    if (!component || !detail || !gap.advisoryCount) {
      remaining.push(gap);
      continue;
    }
    const group = groups.get(component) ?? {
      count: 0,
      causes: new Set<string>(),
    };
    group.count = Math.max(group.count, gap.advisoryCount);
    const causes = new Set(
      detail.split(". ").map((sentence) => sentence.trim().replace(/\.$/, "")),
    );
    causes.delete(
      "GitHits could not tell whether the bundled code is affected",
    );
    if (causes.has(BUNDLED_SCOPE_REASONS[1][0]))
      causes.delete("Git history alone cannot clear this release");
    for (const cause of causes) if (cause) group.causes.add(cause);
    groups.set(component, group);
  }
  const lines = [...groups]
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(([component, { count, causes }]) => {
      const reasons = BUNDLED_SCOPE_REASONS.filter(([phrase]) =>
        causes.delete(phrase),
      ).map(([, reason]) => reason);
      const explanation = reasons.length ? ` (${reasons.join(", ")})` : "";
      const remainingCauses = causes.size
        ? ` ${[...causes].sort().join(". ")}. ${BUNDLED_SCOPE_RECOVERY}`
        : "";
      const noun = count === 1 ? "advisory" : "advisories";
      return sanitizeTerminalText(
        `${component}: at least ${count} ${noun} unresolved in bundled code${explanation}.${remainingCauses} Details: ${verboseFlag}`,
      );
    });
  return { lines, remaining };
}

function compactGapMessage(gap: GapGuidance): string {
  const { advisoryId, message } = gap;
  if (!advisoryId) return message;
  // Bundled Git checks share a reason code but carry the specific causes in prose.
  if (gap.reason === "bundled_git_scope_unresolved") {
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
    const known = COMPACT_GAP_WORDING.get(gap.reason);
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

import type { VulnerabilityCoverageGap } from "@githits/core-internal";
import { sanitizeTerminalText } from "./terminal-text.js";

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
  gaps: readonly VulnerabilityCoverageGap[],
): string[] {
  const byAdvisory = new Map<string, VulnerabilityCoverageGap[]>();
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

function formatGapGuidance(gaps: readonly VulnerabilityCoverageGap[]): string {
  const conditions = new Set<string>();
  const checks = new Set<string>();
  const steps = new Set<string>();
  const details = new Set<string>();
  const ordered = [...gaps].sort((a, b) =>
    a.reason < b.reason ? -1 : a.reason > b.reason ? 1 : 0,
  );
  for (const gap of ordered) {
    const known = COMPACT_GAP_WORDING.get(gap.reason);
    const retryMs = gap.retryAt ? Date.parse(gap.retryAt) : Number.NaN;
    const retry = Number.isFinite(retryMs)
      ? new Date(retryMs).toISOString().slice(0, 16).replace("T", " ")
      : undefined;
    if (known && !retry) {
      conditions.add(known.condition);
      if ("check" in known) checks.add(known.check);
      else steps.add(known.nextStep);
      continue;
    }
    // The compact heading already shows the ID prefixed by the backend.
    const prefix = gap.advisoryId ? `${gap.advisoryId} — ` : undefined;
    const message =
      prefix && gap.message.startsWith(prefix)
        ? gap.message.slice(prefix.length)
        : gap.message;
    const guidance = known
      ? `${coverageConditionSentence(known.condition)} ${"check" in known ? `Check ${known.check}.` : known.nextStep}`
      : sanitizeTerminalText(
          `${message} ${gap.nextStep}`.replace(/\s+/g, " "),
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
    ...details,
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

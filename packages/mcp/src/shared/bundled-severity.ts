import { sanitizeTerminalText } from "./terminal-text.js";

export type VulnSeverityLabel = "critical" | "high" | "medium" | "low";

/** CVSS band of a score. A zero or missing score has none. */
export function vulnSeverityLabel(
  score: number | null | undefined,
): VulnSeverityLabel | undefined {
  if (typeof score !== "number" || score <= 0) return undefined;
  if (score >= 9) return "critical";
  if (score >= 7) return "high";
  if (score >= 4) return "medium";
  return "low";
}

/** An advisory of a bundled component, as any view selects its severity. */
export interface BundledSeverity {
  id: string;
  severityBand?: string;
  severityScore?: number | null;
  /** `SEVERITY_LABEL` marks a band that the publisher named. */
  severityType?: string | null;
}

const BANDS = ["critical", "high", "medium", "low", "unrated"];

/** The publisher's band, else the band of the score; `unrated` without either. */
export function severityBand(row: Omit<BundledSeverity, "id">): string {
  const band =
    row.severityBand?.toLowerCase() ?? vulnSeverityLabel(row.severityScore);
  return !band || band === "unscored" ? "unrated" : band;
}

function bandRank(row: BundledSeverity): number {
  const index = BANDS.indexOf(severityBand(row));
  return index < 0 ? BANDS.length : index;
}

/** Highest band first, then score. */
function compareSeverity(a: BundledSeverity, b: BundledSeverity): number {
  return (
    bandRank(a) - bandRank(b) ||
    (b.severityScore ?? -1) - (a.severityScore ?? -1)
  );
}

/**
 * Each advisory once at its highest severity, most severe first. Artifact
 * groups and platforms can repeat an advisory.
 */
export function rankAdvisories<T extends BundledSeverity>(
  rows: Iterable<T>,
): T[] {
  const byId = new Map<string, T>();
  for (const row of rows) {
    const previous = byId.get(row.id);
    if (!previous || compareSeverity(row, previous) < 0) byId.set(row.id, row);
  }
  return [...byId.values()].sort(
    (a, b) => compareSeverity(a, b) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
}

/**
 * Orders bundled libraries by their most severe advisory (band, then score),
 * then by their number of advisories.
 */
export function compareLibraries(
  a: readonly BundledSeverity[],
  b: readonly BundledSeverity[],
): number {
  const [left, right] = [rankAdvisories(a), rankAdvisories(b)];
  const [first, second] = [left[0], right[0]];
  return (
    (first && second ? compareSeverity(first, second) : 0) ||
    right.length - left.length
  );
}

/** Such as `1 malware, 3 critical`: the counts above zero, in the given order. */
export function severityCounts(
  counts: Iterable<readonly [string, number]>,
): string {
  return [...counts]
    .filter(([, n]) => n)
    .map(([band, n]) => `${n} ${sanitizeTerminalText(band)}`)
    .join(", ");
}

/** Such as `3 critical, 30 high`, counting each advisory once. */
export function severitySpread(rows: Iterable<BundledSeverity>): string {
  const counts = new Map<string, number>(BANDS.map((band) => [band, 0]));
  for (const row of rankAdvisories(rows)) {
    const band = severityBand(row);
    counts.set(band, (counts.get(band) ?? 0) + 1);
  }
  return severityCounts(counts);
}

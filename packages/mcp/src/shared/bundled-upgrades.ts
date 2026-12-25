import type { VulnerabilityReport } from "@githits/core-internal";
import { sanitizeProse, sanitizeTerminalText } from "./terminal-text.js";

type UpgradeCandidate = NonNullable<
  NonNullable<VulnerabilityReport["security"]>["bundledUpgradeGuidance"]
>["candidates"][number];

export const bundledUpgradeVerdicts = new Map([
  ["verified", "verified"],
  ["conditional_platform", "platform requirements apply"],
  ["partial", "partial fix"],
  ["still_affected", "still affected"],
]);
export const bundledUpgradeBlockers = new Map([
  ["incompatible_platform", "has no compatible build"],
  ["checks_in_progress", "checks in progress"],
  ["unverified", "unverified"],
]);

export function bundledUpgradePlatform(glibc: string | null): string {
  return glibc ? `requires glibc ${sanitizeTerminalText(glibc)}+` : "";
}

export function bundledUpgradeBlocker(status: string): string | undefined {
  const key = status.toLowerCase();
  return bundledUpgradeVerdicts.has(key)
    ? undefined
    : (bundledUpgradeBlockers.get(key) ?? "verdict unknown");
}

/** Older injected services can omit the comparison, and `packageCheck` with it. */
export function isComparedUpgrade<T extends { packageCheck?: string }>(
  candidate: T,
): candidate is T & UpgradeCandidate {
  return candidate.packageCheck !== undefined;
}

/**
 * Compare a suggested upgrade with the advisory IDs of each installed bundled
 * component. An upgrade clears an ID only if it clears every affected copy.
 * `added` holds confirmed advisories that no installed component has.
 */
export function compareUpgrade(
  name: string,
  installed: ReadonlyMap<string, ReadonlySet<string>>,
  candidate: UpgradeCandidate,
): { fixed: number; verified: boolean; added: string[]; line: string } {
  const prefix = `  Upgrade: ${sanitizeTerminalText(name)} ${sanitizeTerminalText(candidate.version)}`;
  const glibc = candidate.requiredGlibcVersion;
  const platform = glibc ? `, ${bundledUpgradePlatform(glibc)}` : "";
  const ids = new Set([...installed.values()].flatMap((set) => [...set]));
  const introduced = candidate.components.flatMap(
    (row) => row.introducedAdvisoryIds,
  );
  const added = new Set(introduced.filter((id) => !ids.has(id)));
  const blocked = (reason: string) => ({
    fixed: 0,
    verified: false,
    added: [...added],
    line: `${prefix} ${reason}${platform}`,
  });
  const blocker = bundledUpgradeBlocker(candidate.status);
  if (blocker) return blocked(blocker);
  const remaining = new Set<string>();
  const unresolved = new Set<string>();
  for (const [component, current] of installed) {
    const row = candidate.components.find((r) => r.component === component);
    if (
      !row ||
      row.clearedAdvisoryCount +
        new Set([...row.remainingAdvisoryIds, ...row.unresolvedAdvisoryIds])
          .size !==
        current.size ||
      !row.remainingAdvisoryIds.every((id) => current.has(id)) ||
      !row.unresolvedAdvisoryIds.every((id) => current.has(id))
    )
      return blocked("comparison incomplete");
    for (const id of row.remainingAdvisoryIds) remaining.add(id);
    for (const id of row.unresolvedAdvisoryIds) unresolved.add(id);
  }
  for (const id of introduced) if (ids.has(id)) remaining.add(id);
  for (const row of candidate.components) {
    // Candidate-only is relative to one component. Another installed
    // component can carry that same ID, preventing package-wide clearance.
    for (const id of row.unresolvedCandidateAdvisoryIds ?? [])
      if (ids.has(id)) unresolved.add(id);
  }
  for (const id of remaining) unresolved.delete(id);
  const fixed = ids.size - remaining.size - unresolved.size;
  const versions = candidate.components[0];
  const bundle =
    fixed &&
    installed.size === 1 &&
    versions?.candidateVersions.length &&
    candidate.components.length === 1
      ? ` (${sanitizeProse(versions.component)} ${versions.candidateVersions.map((v) => sanitizeTerminalText(v)).join(", ")})`
      : "";
  const details: string[] = [];
  if (!fixed && remaining.size)
    details.push(
      `${remaining.size} still ${remaining.size === 1 ? "applies" : "apply"}`,
    );
  if (!fixed && added.size) details.push(`${added.size} new`);
  if (unresolved.size) details.push(`${unresolved.size} unresolved`);
  if (fixed && added.size) details.push(`${added.size} new`);
  if (candidate.packageCheck && candidate.packageCheck !== "NON_AFFECTING")
    details.push(
      candidate.packageCheck === "AFFECTED"
        ? "package itself affected"
        : "package check incomplete",
    );
  else if (
    candidate.status === "STILL_AFFECTED" &&
    !remaining.size &&
    !added.size
  )
    details.push("still affected");
  else if (candidate.status === "PARTIAL" && fixed === ids.size && !added.size)
    details.push("other checks failed or incomplete");
  if (candidate.status === "CONDITIONAL_PLATFORM" && !platform)
    details.push("platform requirements apply");
  const verdict = fixed
    ? `fixes ${fixed} of ${ids.size}`
    : remaining.size || added.size
      ? "does not help"
      : "no confirmed fixes";
  return {
    fixed,
    verified:
      candidate.status === "VERIFIED" && fixed === ids.size && !details.length,
    added: [...added],
    line: `${prefix}${bundle} ${verdict}${details.length ? ` (${details.join(", ")})` : ""}${platform}`,
  };
}

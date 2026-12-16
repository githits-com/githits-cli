import type { UpstreamAdvisories } from "@githits/core-internal";

/** Keep source claims and Git matches separate from distribution findings. */
export function upstreamAdvisoryLines(
  page: UpstreamAdvisories | null | undefined,
  excerpts?: Map<string, number>,
  position = 1,
): string[] {
  if (page === undefined) return [];
  if (page === null) return ["Upstream advisory evidence unavailable."];
  if (!page.entries.length && !page.truncated) return [];

  const lines = [
    "Upstream only. Check local build settings and patches for exposure.",
  ];
  for (const entry of page.entries) {
    const ids = [...new Set([entry.osvId, entry.ghsaId])].join(" / ");
    const status = entry.commitStatus.toLowerCase().replaceAll("_", "-");
    lines.push(
      `${ids} | ${entry.summary}`,
      `Git commit: ${status}${entry.complete ? "" : " (incomplete)"} | ${entry.repositoryUrl} @ ${entry.commitSha}`,
    );
    for (const component of entry.components) {
      const label = [component.ecosystem, component.name]
        .filter(Boolean)
        .join(":");
      lines.push(
        `${label || "Component unknown"} | affected: ${component.vulnerableVersionRange || "unknown"} | source patches: ${component.patchedVersions || "not reported"}`,
      );
    }
    if (entry.descriptionExcerpt) {
      const key = JSON.stringify([
        entry.ghsaId,
        entry.descriptionTruncated,
        entry.descriptionExcerpt,
      ]);
      const previous = excerpts?.get(key);
      if (previous !== undefined && previous !== position) {
        lines.push(`Same advisory excerpt as [${previous}].`);
      } else {
        excerpts?.set(key, position);
        lines.push(
          entry.descriptionTruncated
            ? "Advisory excerpt (partial)"
            : "Advisory excerpt",
          ...entry.descriptionExcerpt
            .split(/\r?\n/)
            .filter((line) => line.trim())
            .map((line) => `  ${line.trim()}`),
        );
      }
    }
    lines.push(entry.sourceUrl);
  }
  if (page.truncated) lines.push("Upstream advisory list truncated.");
  return lines.map((line) => line.replace(/[\r\n]+/g, " "));
}

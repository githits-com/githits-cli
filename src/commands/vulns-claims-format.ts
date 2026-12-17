import { publisherName } from "./vulns-publication-format.js";
import type { VulnsPackage, VulnsReport } from "./vulns-response.js";

const preview = 3;
/** Package claims are original statements, independent of normalized OSV evidence. */
export function renderPublisherClaims(
  pkg: VulnsPackage,
  report: VulnsReport,
  verbose: boolean,
  add: (s?: string) => void,
): void {
  const claims = pkg.publisherClaims;
  if (!claims) return;
  const shown = verbose ? claims.entries : claims.entries.slice(0, preview);
  for (const claim of shown) {
    const publisher = publisherName(claim.sourcePublisher);
    add(`    Publisher claim: ${publisher} ${claim.originalId}`);
    if (
      !report.advisoryResult?.advisory?.publications.entries.some(
        (p) =>
          p.originalId === claim.originalId &&
          p.sourcePublisher === claim.sourcePublisher &&
          p.url === claim.url,
      )
    )
      add(`      ${claim.url}`);
    const affected = claim.affected;
    if (!affected) {
      add("      Original detail unavailable.");
      continue;
    }
    if (affected.provider) add(`      Provider: ${affected.provider}`);
    if (affected.packageName)
      add(`      Package name: ${affected.packageName}`);
    if (
      affected.product &&
      affected.product !==
        (pkg.target?.slice(pkg.target.indexOf(":") + 1) ?? pkg.name)
    )
      add(`      Product: ${affected.product}`);
    if (affected.defaultStatus !== null)
      add(`      Default status: ${affected.defaultStatus}`);
    const rules = affected.versionRules;
    for (const rule of verbose ? rules : rules.slice(0, preview)) {
      const parts: string[] = [];
      if (rule.version !== null)
        parts.push(
          rule.lessThan !== null || rule.lessThanOrEqual !== null
            ? `from ${rule.version} (inclusive)`
            : `version ${rule.version}`,
        );
      if (rule.lessThan !== null)
        parts.push(`before ${rule.lessThan} (exclusive)`);
      if (rule.lessThanOrEqual !== null)
        parts.push(`through ${rule.lessThanOrEqual} (inclusive)`);
      add(
        `      ${rule.status ?? "Status unspecified"}: ${parts.join("; ") || "version unspecified"}${rule.versionType !== null ? ` | scheme: ${rule.versionType}` : ""}`,
      );
      if (!verbose && rule.changes.length > 10)
        add(
          `        ${rule.changes.length} changes omitted as one sequence; use --verbose --json.`,
        );
      else
        for (const change of rule.changes)
          add(
            `        At ${change.at ?? "unknown version"}: ${change.status ?? "unknown status"}`,
          );
    }
    if (!rules.length) add("      No version rules reported.");
    if (!verbose && rules.length > preview)
      add(`      ${rules.length - preview} more rules; use --verbose.`);
  }
  if (!verbose && claims.entries.length > preview)
    add(
      `    ${claims.entries.length - preview} more publisher claims; use --verbose.`,
    );
  if (claims.truncated)
    add("    Source response omitted publisher claims or original details.");
}

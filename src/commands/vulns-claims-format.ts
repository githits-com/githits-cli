import { publisherName } from "./vulns-publication-format.js";
import type { VulnsPackage, VulnsReport } from "./vulns-response.js";

const preview = 3;
type Claim = NonNullable<VulnsPackage["publisherClaims"]>["entries"][number];

function compactClaim(affected: Claim["affected"]): string {
  if (!affected) return "claim detail unavailable";
  const rules = affected.versionRules;
  const rule = rules.find((r) => r.status === "affected") ?? rules[0];
  if (!rule) return "no version rules reported";

  const bounds: string[] = [];
  if (rule.version !== null)
    bounds.push(
      rule.lessThan !== null || rule.lessThanOrEqual !== null
        ? `>=${rule.version}`
        : rule.version,
    );
  if (rule.lessThan !== null) bounds.push(`<${rule.lessThan}`);
  if (rule.lessThanOrEqual !== null) bounds.push(`<=${rule.lessThanOrEqual}`);

  const changes = rule.changes.length > 0;
  const details: string[] = [];
  if (changes) details.push("status changes");
  if (rules.length > 1)
    details.push(
      `+${rules.length - 1} ${rules.length === 2 ? "rule" : "rules"}`,
    );
  const suffix = details.length
    ? ` (${details.join(", ")}, see --verbose)`
    : "";
  return `${changes ? "initially " : ""}${rule.status ?? "status unspecified"} ${bounds.join(" ") || "version unspecified"}${suffix}`;
}

/** Package claims are original statements, independent of normalized OSV evidence. */
export function renderPublisherClaims(
  pkg: VulnsPackage,
  report: VulnsReport,
  verbose: boolean,
  add: (s?: string) => void,
): void {
  const claims = pkg.publisherClaims;
  if (!claims) return;
  const advisory = report.advisoryResult?.advisory;
  const shown = verbose ? claims.entries : claims.entries.slice(0, preview);
  for (const claim of shown) {
    const publisher = publisherName(claim.sourcePublisher);
    const linked = advisory?.publications.entries.some(
      (p) =>
        p.originalId === claim.originalId &&
        p.sourcePublisher === claim.sourcePublisher &&
        p.url === claim.url,
    );
    if (!verbose) {
      const original =
        linked && advisory?.id === claim.originalId
          ? ""
          : ` ${claim.originalId}`;
      add(`    ${publisher}${original}: ${compactClaim(claim.affected)}`);
      if (!linked) add(`      ${claim.url}`);
      continue;
    }
    add(`    Publisher claim: ${publisher} ${claim.originalId}`);
    if (!linked) add(`      ${claim.url}`);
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
    for (const rule of rules) {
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
      for (const change of rule.changes)
        add(
          `        At ${change.at ?? "unknown version"}: ${change.status ?? "unknown status"}`,
        );
    }
    if (!rules.length) add("      No version rules reported.");
  }
  if (!verbose && claims.entries.length > preview)
    add(
      `    ${claims.entries.length - preview} more publisher claims; use --verbose.`,
    );
  if (claims.truncated)
    add("    Source response omitted publisher claims or original details.");
}

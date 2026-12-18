import { literalMarkdownLines } from "@githits/mcp/internal";
import type {
  VulnsPublicationAffected,
  VulnsReport,
} from "./vulns-response.js";

const preview = 3;
/** Prose is a preview in text mode; the complete returned text remains in detailed JSON. */
export function renderSourceText(
  text: string,
  add: (s?: string) => void,
  lines: string[],
): void {
  const normalized = text.replace(/\r\n?/g, "\n");
  const shown = Array.from(normalized.split("\n").slice(0, 12).join("\n"))
    .slice(0, 800)
    .join("");
  lines.push(...literalMarkdownLines(shown));
  if (shown.length < normalized.length)
    add("  Text preview; use --verbose --json for the complete returned text.");
}
/** Use one publisher label vocabulary for original and package claim attribution. */
export function publisherName(sourcePublisher: string): string {
  switch (sourcePublisher) {
    case "CVE_LIST":
      return "CVE List";
    case "GITHUB_PROJECT":
      return "GitHub";
    case "OSV":
      return "OSV";
    case "VCPKG":
      return "vcpkg";
    default:
      return sourcePublisher;
  }
}
function name(a: VulnsPublicationAffected): string {
  const pkg = a.package;
  return pkg
    ? `${pkg.ecosystem ? `${pkg.ecosystem}:` : ""}${pkg.name}`
    : a.packageName || a.product || a.repository || "unspecified";
}

/** A publication link identifies aliases once, without repeating the requested ID. */
export function renderPublicationLinks(
  report: VulnsReport,
  verbose: boolean,
  add: (s?: string) => void,
): void {
  const a = report.advisoryResult?.advisory;
  if (!a) return;
  const identified = new Set([
    report.inputId.trim(),
    a.id,
    ...a.publications.entries.map((p) => p.originalId),
  ]);
  const aliases = a.aliases.filter((id) => !identified.has(id));
  if (aliases.length || a.aliasesTruncated)
    add(
      `Known IDs: ${aliases.join(", ") || "more omitted"}${aliases.length && a.aliasesTruncated ? " (more omitted)" : ""}`,
    );
  for (const p of a.publications.entries) {
    add(
      `${publisherName(p.sourcePublisher)}${p.originalId !== a.id ? ` ${p.originalId}` : ""}${p.state !== "ACTIVE" ? ` [${p.state}]` : ""}: ${p.url}`,
    );
    if (!verbose && p.sourcePublisher === "GITHUB_PROJECT" && p.affected) {
      for (const entry of p.affected.slice(0, preview))
        add(
          `  ${name(entry)} ${entry.vulnerableVersionRange || "range unavailable"} | ${entry.patchedVersions?.trim() ? `source-reported patches: ${entry.patchedVersions.trim()}` : "no patch declared"}`,
        );
      if (p.affected.length > preview)
        add(
          `  ${p.affected.length - preview} more declarations; use --verbose --json.`,
        );
    }
  }
  if (a.publications.truncated)
    add("More publications omitted by the source response.");
}

/** Only text is previewed; detailed JSON retains each self-contained source declaration. */
export function renderPublicationDetails(
  report: VulnsReport,
  add: (s?: string) => void,
  lines: string[],
): void {
  const a = report.advisoryResult?.advisory;
  if (!a) return;
  if (a.explanation && a.explanation !== report.advisory?.explanation) {
    add();
    add("Advisory text:");
    renderSourceText(a.explanation, add, lines);
  }
  const representative = a.publications.entries.find((p) => p.representative);
  if (
    a.detailsTruncated &&
    (a.explanation || representative?.detailsRef !== "advisory")
  )
    add(
      `Description truncated; open ${representative ? `${publisherName(representative.sourcePublisher)} ${representative.originalId}` : "the source publication"} above.`,
    );
  if (a.publishedAt) add(`Published: ${a.publishedAt}`);
  if (a.modifiedAt && a.modifiedAt !== a.publishedAt)
    add(`Updated: ${a.modifiedAt}`);
  for (const p of a.publications.entries) {
    if (p.detailsRef === "advisory") continue;
    if (
      !p.severity?.length &&
      !p.affected?.length &&
      !p.references?.length &&
      !p.summary &&
      !p.withdrawnAt &&
      !p.affectedTruncated &&
      !p.referencesTruncated &&
      !p.severityTruncated
    )
      continue;
    add();
    add(`${publisherName(p.sourcePublisher)} ${p.originalId}:`);
    if (p.summary) add(`  ${p.summary}`);
    if (p.withdrawnAt) add(`  Withdrawn: ${p.withdrawnAt}`);
    for (const severity of (p.severity ?? []).slice(0, preview))
      add(
        `  ${severity.type.replace(/^CVSS_V([234])$/, "CVSS v$1")}${"vector" in severity ? " vector" : ""}: ${"vector" in severity ? severity.vector : severity.value}${severity.provider ? ` | provider: ${severity.provider}` : ""}${severity.source ? ` (${severity.source})` : ""}`,
      );
    if ((p.severity?.length ?? 0) > preview)
      add(
        `  ${(p.severity?.length ?? 0) - preview} more severity reports; use --verbose --json.`,
      );
    renderAffected(p.affected ?? [], add);
    const references = (p.references ?? []).filter(
      (r, i, all) =>
        r.url !== p.url &&
        all.findIndex((v) => v.url === r.url && v.type === r.type) === i,
    );
    for (const ref of references.slice(0, preview))
      add(`  ${ref.type}: ${ref.url || "URL unavailable"}`);
    if (references.length > preview)
      add(
        `  ${references.length - preview} more references; use --verbose --json.`,
      );
    const omitted = [
      ["severity", p.severityTruncated],
      ["references", p.referencesTruncated],
      ["affected declarations", p.affectedTruncated],
    ]
      .filter(([, truncated]) => truncated)
      .map(([label]) => label);
    if (omitted.length)
      add(`  Source response omitted more ${omitted.join(", ")}.`);
  }
}

function renderAffected(
  entries: VulnsPublicationAffected[],
  add: (s?: string) => void,
): void {
  if (!entries.length) return;
  const shown = entries.slice(0, preview);
  const shared = new Map<string, string>();
  for (const key of [
    "provider",
    "vendor",
    "collectionUrl",
    "repository",
    "defaultStatus",
  ] as const) {
    const value = entries[0]?.[key];
    if (value && shown.every((entry) => entry[key] === value))
      shared.set(key, value);
  }
  const labels = {
    provider: "Provider",
    vendor: "Vendor",
    collectionUrl: "Collection",
    repository: "Repository",
    defaultStatus: "Default status",
  } as const;
  if (entries.length > preview)
    add(`  Affected declarations (${preview} of ${entries.length}):`);
  for (const [key, value] of shared)
    add(`  ${labels[key as keyof typeof labels]}: ${value}`);
  for (const a of shown) {
    const context = [
      name(a),
      a.product && a.product !== name(a) ? a.product : undefined,
      ...(["provider", "vendor", "defaultStatus"] as const).flatMap((key) =>
        a[key] && !shared.has(key) ? [`${labels[key]}: ${a[key]}`] : [],
      ),
    ]
      .filter(Boolean)
      .join(" | ");
    add(`  Affected: ${context}`);
    for (const key of ["collectionUrl", "repository"] as const)
      if (a[key] && !shared.has(key) && a[key] !== name(a))
        add(`    ${labels[key]}: ${a[key]}`);
    if (a.package?.purl) add(`    ${a.package.purl}`);
    if (a.vulnerableVersionRange) add(`    Range: ${a.vulnerableVersionRange}`);
    if (a.patchedVersions !== undefined)
      add(`    Source patches: ${a.patchedVersions || "none declared"}`);
    if (a.versions?.length)
      add(
        `    Versions/tags: ${a.versions.slice(0, preview).join(", ")}${a.versions.length > preview ? ` (${a.versions.length - preview} more; use --verbose --json)` : ""}`,
      );
    for (const rule of (a.versionRules ?? []).slice(0, preview)) {
      const parts = [
        ["version", rule.version],
        ["scheme", rule.versionType],
        ["status", rule.status],
        ["<", rule.lessThan],
        ["<=", rule.lessThanOrEqual],
      ]
        .filter(([, v]) => v !== undefined)
        .map(([label, v]) => `${label}: ${v}`);
      add(`    Rule: ${parts.join("; ") || "unspecified"}`);
      if ((rule.changes?.length ?? 0) > 10)
        add(
          `      ${rule.changes?.length} changes omitted as one sequence; use --verbose --json.`,
        );
      else
        for (const change of rule.changes ?? [])
          add(
            `      At ${change.at ?? "unknown version"}: ${change.status ?? "unknown status"}`,
          );
    }
    if ((a.versionRules?.length ?? 0) > preview)
      add(
        `    ${(a.versionRules?.length ?? 0) - preview} more rules; use --verbose --json.`,
      );
    for (const range of (a.ranges ?? []).slice(0, preview)) {
      add(`    ${range.type}${range.repo ? ` ${range.repo}` : ""}`);
      if (range.events.length > 10) {
        add(
          `      ${range.events.length} events omitted as one sequence; use --verbose --json.`,
        );
        continue;
      }
      for (const event of range.events)
        add(
          `      ${Object.entries(event)
            .map(
              ([k, v]) => `${k === "lastAffected" ? "last affected" : k}: ${v}`,
            )
            .join("; ")}`,
        );
    }
    if ((a.ranges?.length ?? 0) > preview)
      add(
        `    ${(a.ranges?.length ?? 0) - preview} more ranges; use --verbose --json.`,
      );
  }
  if (entries.length > preview)
    add(
      `  ${entries.length - preview} more declarations; use --verbose --json.`,
    );
}

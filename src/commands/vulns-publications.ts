import type { AdvisoryLookup } from "@githits/core-internal";
import type {
  VulnsPublication,
  VulnsPublicationAffected,
  VulnsReport,
} from "./vulns-response.js";

type Original = NonNullable<
  NonNullable<AdvisoryLookup["advisoryResult"]>["advisory"]
>["advisoryPublications"]["entries"][number];
type Affected = NonNullable<Original["affected"]>[number];

/** Remove absent fields, not source declarations or meaningful empty strings. */
function compact(value: unknown, omitEmptyArrays = false): unknown {
  if (Array.isArray(value))
    return value.map((v) => compact(v, omitEmptyArrays));
  if (value !== null && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value)
        .filter(
          ([, v]) =>
            v !== null &&
            v !== undefined &&
            !(omitEmptyArrays && Array.isArray(v) && !v.length),
        )
        .map(([k, v]) => [k, compact(v, omitEmptyArrays)]),
    );
  return value;
}
/** Preserve every declaration in source order without nullable/empty scaffolding. */
export function projectAffected(
  entries: Affected[],
): VulnsPublicationAffected[] {
  return entries.map(
    (entry) => compact(entry, true) as VulnsPublicationAffected,
  );
}

/** Compare source facts without conflating distinct observations of the same ID. */
function preserved(
  observed: unknown,
  full: unknown,
  truncated = false,
): boolean {
  if (Array.isArray(observed))
    return (
      Array.isArray(full) &&
      (observed.length > 0 || full.length === 0) &&
      (truncated
        ? observed.length <= full.length
        : observed.length === full.length) &&
      observed.every((v, i) => preserved(v, full[i], truncated))
    );
  if (observed !== null && typeof observed === "object")
    return (
      full !== null &&
      typeof full === "object" &&
      Object.entries(observed).every(([k, v]) =>
        preserved(v, (full as Record<string, unknown>)[k], truncated),
      )
    );
  return observed === full;
}

/**
 * Whether `advisory` is the record of this publication. Publishers share IDs, so
 * the ID alone does not say so. An OSV record can have another URL than its
 * publication. A record of any other publisher has the same one.
 */
export function isServedPublication(
  publication: Pick<VulnsPublication, "sourcePublisher" | "originalId" | "url">,
  advisory: { id: string; url: string },
): boolean {
  return (
    publication.originalId === advisory.id &&
    (publication.sourcePublisher === "OSV" || publication.url === advisory.url)
  );
}

/** Keep the payload of the served publication and project originals once in the public projection. */
export function compactPublicationDetails(
  report: VulnsReport,
  lookup: AdvisoryLookup | undefined,
  verbose: boolean,
): void {
  const canonical = report.advisoryResult?.advisory;
  if (!canonical) return;
  const raw = lookup?.advisoryResult?.advisory;
  const legacy = report.advisory;
  for (const [index, publication] of canonical.publications.entries.entries()) {
    const original = raw?.advisoryPublications.entries[index];
    if (
      !verbose ||
      !legacy ||
      !original ||
      !isServedPublication(publication, legacy)
    )
      continue;
    if (
      (publication.state === "ACTIVE" && legacy.withdrawnAt) ||
      (publication.state === "WITHDRAWN" && !legacy.withdrawnAt)
    )
      continue;
    const severity = publication.severity;
    const affected = original.affected?.map((a) => compact(a));
    const full =
      legacy.originalAffected?.map((a) => ({
        ...a,
        ranges: a.ranges ?? [],
        versions: a.versions ?? [],
        versionRules: [],
      })) ?? [];
    if (
      !preserved(
        severity ?? [],
        legacy.severity ?? [],
        original.severityTruncated,
      ) ||
      !preserved(
        original.references ?? [],
        legacy.references ?? [],
        original.referencesTruncated,
      ) ||
      !preserved(affected ?? [], full, original.affectedTruncated)
    )
      continue;
    publication.detailsRef = "advisory";
    delete publication.severity;
    delete publication.references;
    delete publication.affected;
    if (publication.representative) {
      if (
        canonical.explanation === legacy.explanation ||
        (canonical.detailsTruncated &&
          canonical.explanation &&
          legacy.explanation?.startsWith(canonical.explanation))
      )
        delete canonical.explanation;
      for (const k of ["publishedAt", "modifiedAt"] as const)
        if (canonical[k] === legacy[k]) delete canonical[k];
    }
  }
  const remaining = report.githubProjectRecords?.filter((project) => {
    const index = canonical.publications.entries.findIndex(
      (p) =>
        p.sourcePublisher === "GITHUB_PROJECT" &&
        p.originalId === project.osvId &&
        p.url === project.sourceUrl,
    );
    const publication = canonical.publications.entries[index];
    if (!publication) return true;
    if (
      publication.representative &&
      project.summary &&
      canonical.summary &&
      project.summary !== canonical.summary
    )
      return true;
    if (publication.state === "ACTIVE" && project.withdrawnAt) return true;
    const original = raw?.advisoryPublications.entries[index];
    const projectFacts = original?.affected?.map((a) => ({
      package: a.package
        ? { name: a.package.name, ecosystem: a.package.ecosystem }
        : null,
      vulnerableVersionRange: a.vulnerableVersionRange,
      patchedVersions: a.patchedVersions,
    }));
    if (verbose && !preserved(project.affected, projectFacts)) return true;
    if (
      publication.summary &&
      project.summary &&
      publication.summary !== project.summary
    )
      return true;
    if (
      publication.withdrawnAt &&
      project.withdrawnAt &&
      publication.withdrawnAt !== project.withdrawnAt
    )
      return true;
    if (!verbose) {
      const affected = project.affected.map(
        (a) => compact(a, true) as VulnsPublicationAffected,
      );
      if (publication.affected && !preserved(affected, publication.affected))
        return true;
      publication.affected = affected;
    }
    if (project.summary && project.summary !== canonical.summary)
      publication.summary = project.summary;
    if (project.withdrawnAt) publication.withdrawnAt = project.withdrawnAt;
    return false;
  });
  if (remaining?.length) report.githubProjectRecords = remaining;
  else delete report.githubProjectRecords;
}

import type {
  ChangelogReleaseEvidence,
  PackageReleaseProvenance,
} from "@githits/core-internal";
import { formatSourceIdentity } from "./source-provenance-text.js";
import { sanitizeTerminalText } from "./terminal-text.js";

/** JSON preserves the proved identity and omits null wire fields. */
export function projectReleaseProvenance(
  provenance: PackageReleaseProvenance | null | undefined,
): PackageReleaseProvenance | undefined {
  if (!provenance) return undefined;
  return provenance.kind === "REGISTRY" ? { kind: "REGISTRY" } : provenance;
}

/** Render the tag name with the source tools' compact repository and commit. */
export function formatReleaseTagSource(
  provenance: PackageReleaseProvenance | null | undefined,
): string | undefined {
  if (provenance?.kind !== "REPOSITORY_TAG") return undefined;
  const tag = provenance.gitRef.replace(/^refs\/tags\//, "");
  const source = formatSourceIdentity(provenance);
  return sanitizeTerminalText(`repository tag ${tag} at ${source}`);
}

/** Describe tag provenance without implying an advisory or coverage verdict. */
export function formatReleaseProvenance(
  provenance: PackageReleaseProvenance | null | undefined,
): string | undefined {
  const source = formatReleaseTagSource(provenance);
  return source
    ? `Source: ${source}.\nGo publishes no module version for this release.`
    : undefined;
}

/** Entry-level evidence omits the ordinary registry identity. */
export function projectChangelogReleaseEvidence(
  entry: ChangelogReleaseEvidence,
): ChangelogReleaseEvidence {
  const {
    releaseProvenance,
    releaseProvenanceUnavailableReason,
    projectTagUnavailableReason,
  } = entry;
  return {
    ...(releaseProvenance?.kind === "REPOSITORY_TAG"
      ? { releaseProvenance }
      : {}),
    ...(releaseProvenanceUnavailableReason
      ? { releaseProvenanceUnavailableReason }
      : {}),
    ...(projectTagUnavailableReason ? { projectTagUnavailableReason } : {}),
  };
}

export function formatChangelogReleaseEvidence(
  entry: (ChangelogReleaseEvidence & { version: string | null }) | undefined,
): string | undefined {
  const provenance = entry?.releaseProvenance;
  if (provenance?.kind === "REPOSITORY_TAG") {
    const tag = provenance.gitRef.replace(/^refs\/tags\//, "");
    return sanitizeTerminalText(
      `repository tag ${tag} at ${provenance.commitSha.slice(0, 8)}`,
    );
  }
  const tagUnverified = "tag could not be verified (retry)";
  const notesNotUsed = "project tag notes not used";
  switch (entry?.releaseProvenanceUnavailableReason) {
    case "TAG_UNAVAILABLE":
      return tagUnverified;
    case "AMBIGUOUS_TAG": {
      const version = sanitizeTerminalText(entry.version ?? "").replace(
        /^v/,
        "",
      );
      return version
        ? `ambiguous tag (${version} and v${version} both exist)`
        : "ambiguous tag";
    }
  }
  switch (entry?.projectTagUnavailableReason) {
    case "TAG_UNAVAILABLE":
      return `${notesNotUsed}: ${tagUnverified}`;
    case "PUBLICATION_UNVERIFIED":
      return `${notesNotUsed}: published module could not be matched to the tag`;
    case "DIFFERENT_CHECKOUT":
      return `${notesNotUsed}: tag and published module point to different repositories or commits`;
  }
}

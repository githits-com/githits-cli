import type { PackageReleaseProvenance } from "@githits/core-internal";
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

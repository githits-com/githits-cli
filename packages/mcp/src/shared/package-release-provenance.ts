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

/** Describe tag provenance without implying an advisory or coverage verdict. */
export function formatReleaseProvenance(
  provenance: PackageReleaseProvenance | null | undefined,
  subject?: string,
): string | undefined {
  if (provenance?.kind !== "REPOSITORY_TAG") return undefined;
  const source = formatSourceIdentity(provenance);
  return sanitizeTerminalText(
    `${subject ? `${subject}: ` : ""}Based on repository tag ${provenance.gitRef} at ${source}. Go publishes no module version for it.`,
  );
}

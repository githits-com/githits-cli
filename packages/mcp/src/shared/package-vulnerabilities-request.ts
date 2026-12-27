/**
 * Shared request builder for the `package_vulnerabilities` tool. Both
 * the CLI command and the MCP tool normalise their inputs through this
 * module.
 *
 * Responsibilities:
 * - Trim whitespace on `packageName`; reject empty strings with
 *   `InvalidPackageSpecError`.
 * - Normalise registry case and validate against the shared registry
 *   surface via `pkgseer-registry`; reject unknown registries with
 *   the generic `UnsupportedRegistryError` message.
 * - Gate against the vulnerability-query's narrower registry support
 *   (Zig is excluded). Known-
 *   but-unsupported registries are rejected client-side with a
 *   tool-specific message so the backend never sees them. The
 *   predicate `supportsVulnerabilitiesRegistry` lives in
 *   `pkgseer-capabilities.ts` (not `pkgseer-registry.ts`) because it is a
 *   tool-specific capability matrix, not a registry-taxonomy concern.
 * - Map `minSeverity` label → CVSS float threshold (backend takes a
 *   `Float`; CLI/MCP accept a label for discoverability). Uppercase
 *   input is tolerated.
 * - Normalise exact Go versions to their canonical `v`-prefixed form.
 *   Reject tag-style versions with a leading `v` (`v1.2.3`) for other
 *   registries except Swift, where `v`-prefixed release tags are accepted.
 *   The live backend currently answers other tag-style inputs with an
 *   unhelpful generic error, so we fail fast with an actionable message.
 *   TODO(backend): replace this narrow guard with typed,
 *   ecosystem-aware version validation from the backend. Do not grow
 *   ad hoc normalization rules here.
 */

import type { PackageVulnerabilitiesParams } from "@githits/core-internal";
import {
  PKGSEER_REGISTRY_LIST,
  parsePkgseerRegistryArg,
  toPkgseerRegistry,
} from "@githits/core-internal";
import {
  InvalidPackageSpecError,
  UnsupportedRegistryError,
} from "./package-spec.js";
import { normalisePackageVersion } from "./package-version.js";
import {
  SUPPORTED_VULN_REGISTRIES_HUMAN,
  supportsVulnerabilitiesRegistry,
} from "./pkgseer-capabilities.js";

/**
 * Raised when the caller targets a registry that is unsupported by
 * the vulnerabilities query specifically (rather than being unknown
 * to the spec parser). Name-prefix `Unsupported` routes via the
 * shared classifier to `INVALID_ARGUMENT`. Message is tool-specific
 * and points the caller at the supported set.
 */
export class UnsupportedVulnerabilitiesRegistryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnsupportedVulnerabilitiesRegistryError";
  }
}

export type SeverityLabel = "low" | "medium" | "high" | "critical";

export const SEVERITY_LABEL_TO_CVSS: Readonly<Record<SeverityLabel, number>> = {
  // 0.1 excludes null-severity advisories (backend drops null when any
  // filter is set) without functionally suppressing `low`-banded
  // entries. Agents/users rarely want to see a million irrelevant
  // advisories, but `--severity low` is available for completeness.
  low: 0.1,
  medium: 4.0,
  high: 7.0,
  critical: 9.0,
};

export { supportsVulnerabilitiesRegistry } from "./pkgseer-capabilities.js";

export interface PackageVulnerabilitiesRequestInput {
  /** Host syntax for argument-error recovery. */
  surface?: "cli" | "mcp";
  /** Lowercase registry surface value (`npm`, `pypi`, …). */
  registry: string;
  /** Raw package name — may carry surrounding whitespace. */
  packageName: string;
  /** Optional version string — backend defaults to latest when omitted. */
  version?: string;
  /** Optional severity label; uppercase tolerated. */
  minSeverity?: string;
  /** Optional flag to include withdrawn advisories. */
  includeWithdrawn?: boolean;
  /** Optional flag; only true enables the extra graph-analysis request. Omission/false preserve direct-only behavior. */
  includeTransitive?: boolean;
  /** Advisory rows to return. Defaults to advisories affecting the inspected version. */
  advisoryScope?: string;
  includeSourceDetails?: boolean;
}

export interface PackageVulnerabilitiesFilterEcho {
  minSeverity?: SeverityLabel;
  includeWithdrawn?: true;
  advisoryScope?: AdvisoryScopeLabel;
}

/** `disputed` lists non-affecting advisories a package source calls affected. */
export type AdvisoryScopeLabel =
  | "affected"
  | "non_affecting"
  | "disputed"
  | "unknown"
  | "all";

const ADVISORY_SCOPE_TO_GRAPHQL = {
  affected: "AFFECTED",
  non_affecting: "NON_AFFECTING",
  disputed: "NON_AFFECTING",
  unknown: "UNKNOWN",
  all: "ALL",
} as const;

export interface PackageVulnerabilitiesRequestBuildResult {
  params: PackageVulnerabilitiesParams;
  filter?: PackageVulnerabilitiesFilterEcho;
}

export function buildPackageVulnerabilitiesParams(
  input: PackageVulnerabilitiesRequestInput,
): PackageVulnerabilitiesRequestBuildResult {
  const trimmedName = input.packageName?.trim() ?? "";
  if (!trimmedName) {
    throw new InvalidPackageSpecError("Package name is required.");
  }

  const registryArg = parsePkgseerRegistryArg(input.registry ?? "");
  if (!registryArg) {
    throw new UnsupportedRegistryError(
      `Unsupported registry '${input.registry}'. Supported: ${PKGSEER_REGISTRY_LIST}.`,
    );
  }

  const registry = toPkgseerRegistry(registryArg);
  if (!supportsVulnerabilitiesRegistry(registry)) {
    throw new UnsupportedVulnerabilitiesRegistryError(
      `pkg vulns only supports ${SUPPORTED_VULN_REGISTRIES_HUMAN}. Got: ${registryArg}.`,
    );
  }
  // The dependency graph uses base releases, not the exact vcpkg port catalog.
  if (registry === "VCPKG" && input.includeTransitive === true) {
    throw new UnsupportedVulnerabilitiesRegistryError(
      "Transitive vulnerability analysis is unavailable for vcpkg. Request a direct vulnerability report for the port.",
    );
  }

  const severityLabel = resolveMinSeverityLabel(input.minSeverity);
  const minSeverity =
    severityLabel !== undefined
      ? SEVERITY_LABEL_TO_CVSS[severityLabel]
      : undefined;
  const version = normalisePackageVersion(input.version, registry, {
    rejectLeadingV: true,
  });

  const advisoryScope = resolveAdvisoryScope(input.advisoryScope);
  // The backend selects disputed exclusions among direct package rows only.
  if (advisoryScope === "disputed" && input.includeTransitive === true)
    throw new InvalidPackageSpecError(
      "The disputed scope lists direct package advisories. Request it without transitive analysis.",
    );
  const filterWithScope = buildFilterEcho(
    severityLabel,
    input.includeWithdrawn,
    advisoryScope,
  );

  return {
    params: {
      registry,
      ...(input.includeSourceDetails === true
        ? { includeSourceDetails: true }
        : {}),
      packageName: trimmedName,
      version,
      minSeverity,
      includeWithdrawn: input.includeWithdrawn,
      includeTransitive: input.includeTransitive,
      advisoryScope: advisoryScope
        ? ADVISORY_SCOPE_TO_GRAPHQL[advisoryScope]
        : undefined,
      ...(advisoryScope === "disputed" ? { disputedOnly: true } : {}),
    },
    ...(filterWithScope ? { filter: filterWithScope } : {}),
  };
}

function resolveMinSeverityLabel(
  raw: string | undefined,
): SeverityLabel | undefined {
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return undefined;
  const lower = trimmed.toLowerCase();
  if (!isSeverityLabel(lower)) {
    throw new InvalidPackageSpecError(
      `Unsupported severity '${raw}'. Expected one of: low, medium, high, critical.`,
    );
  }
  return lower;
}

function buildFilterEcho(
  minSeverity: SeverityLabel | undefined,
  includeWithdrawn: boolean | undefined,
  advisoryScope?: AdvisoryScopeLabel,
): PackageVulnerabilitiesFilterEcho | undefined {
  const filter: PackageVulnerabilitiesFilterEcho = {};
  if (minSeverity !== undefined) filter.minSeverity = minSeverity;
  if (includeWithdrawn === true) filter.includeWithdrawn = true;
  if (advisoryScope !== undefined && advisoryScope !== "affected") {
    filter.advisoryScope = advisoryScope;
  }
  return Object.keys(filter).length > 0 ? filter : undefined;
}

function resolveAdvisoryScope(
  raw: string | undefined,
): AdvisoryScopeLabel | undefined {
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return undefined;
  const lower = trimmed.toLowerCase().replace(/-/g, "_");
  if (
    lower === "affected" ||
    lower === "non_affecting" ||
    lower === "disputed" ||
    lower === "unknown" ||
    lower === "all"
  ) {
    return lower;
  }
  throw new InvalidPackageSpecError(
    `Unsupported advisory scope '${raw}'. Expected one of: affected, non_affecting, disputed, unknown, all.`,
  );
}

export function isSeverityLabel(value: string): value is SeverityLabel {
  return (
    value === "low" ||
    value === "medium" ||
    value === "high" ||
    value === "critical"
  );
}

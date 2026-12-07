/**
 * Shared request builder for the `pkg_info` tool. Both the CLI
 * command and the MCP tool normalise their inputs here, so the two
 * surfaces cannot diverge on validation rules or registry coercion.
 *
 * Responsibilities:
 * - Trim whitespace on `packageName` and reject empty strings with
 *   an `InvalidPackageSpecError` (name-prefixed so the shared
 *   classifier routes it to `INVALID_ARGUMENT`).
 * - Map lowercase registry surface values to the uppercase backend
 *   enum via `toPkgseerRegistry`, rejecting unknown registries with
 *   `UnsupportedRegistryError`.
 *
 * This builder has no defaults to apply, so it returns only
 * `{ params }` — no `defaulted` array.
 */

import type { PackageSummaryTarget } from "@githits/core-internal";
import {
  PKGSEER_REGISTRY_LIST,
  parsePkgseerRegistryArg,
  toPkgseerRegistry,
} from "@githits/core-internal";
import {
  InvalidPackageSpecError,
  parsePackageSpec,
  UnsupportedRegistryError,
} from "./package-spec.js";

export interface PackageSummaryRequestInput {
  /** Lowercase registry surface value (`npm`, `pypi`, …). */
  registry: string;
  /** Raw package name — may carry surrounding whitespace. */
  packageName: string;
  /** Optional exact version or numeric prefix. The registry resolves it. */
  version?: string;
}

export interface PackageSummaryRequestBuildResult {
  params: PackageSummaryTarget;
}

export function buildPackageSummaryParams(
  input: PackageSummaryRequestInput,
): PackageSummaryRequestBuildResult {
  const trimmedName = input.packageName?.trim() ?? "";
  if (!trimmedName) {
    throw new InvalidPackageSpecError("Package name is required.");
  }
  const version = input.version?.trim();
  if (version === "") {
    throw new InvalidPackageSpecError("Package version cannot be empty.");
  }

  const registry = parsePkgseerRegistryArg(input.registry ?? "");
  if (!registry) {
    throw new UnsupportedRegistryError(
      `Unsupported registry '${input.registry}'. Supported: ${PKGSEER_REGISTRY_LIST}.`,
    );
  }

  return {
    params: {
      registry: toPkgseerRegistry(registry),
      packageName: trimmedName,
      ...(version === undefined ? {} : { version }),
    },
  };
}

/** Parse the public target grammar into one strict package overview request. */
export function parsePackageSummaryTarget(spec: string): PackageSummaryTarget {
  const parsed = parsePackageSpec(spec);
  return buildPackageSummaryParams({
    registry: parsed.registry,
    packageName: parsed.name,
    version: parsed.version,
  }).params;
}

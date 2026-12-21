import type {
  ChangelogStatementTier,
  PackageUpgradeDependencyProbeParams,
} from "@githits/core-internal";
import {
  type PkgseerRegistry,
  parsePkgseerRegistryArg,
  toPkgseerRegistry,
} from "@githits/core-internal";
import {
  type ChangelogChangesView,
  normaliseChangelogChanges,
} from "./changelog-changes.js";
import {
  InvalidPackageSpecError,
  UnsupportedRegistryError,
} from "./package-spec.js";
import { normalisePackageVersion } from "./package-version.js";
import {
  SEVERITY_LABEL_TO_CVSS,
  type SeverityLabel,
} from "./package-vulnerabilities-request.js";

export interface UpgradeReviewPackageInput {
  registry: string;
  packageName: string;
  currentVersion: string;
  targetVersion: string;
}

export interface PackageUpgradeReviewRequestInput {
  registry?: string;
  packageName?: string;
  currentVersion?: string;
  targetVersion?: string;
  packages?: UpgradeReviewPackageInput[];
  includeTransitiveSecurity?: boolean;
  includeDependencyIssues?: boolean;
  minSeverity?: string;
  changes?: string;
  format?: "text" | "json";
  verbose?: boolean;
}

export type UpgradeChangelogSelection = ChangelogChangesView | "focused";

export interface UpgradeReviewPackageRequest {
  registry: PkgseerRegistry;
  registryLabel: string;
  packageName: string;
  currentVersion: string;
  targetVersion: string;
}

export interface PackageUpgradeReviewOptions {
  verbose?: boolean;
  /** Internal selection control; not a public tool argument. */
  changelogView: "text" | "json" | "triage";
  changesSelection: UpgradeChangelogSelection;
  explicitChanges?: ChangelogChangesView;
  statementTiers?: ChangelogStatementTier[];
  includeTransitiveSecurity: boolean;
  includeDependencyIssues: boolean;
  includeDependencyChanges: boolean;
  changelogLimit: number;
  minSeverityLabel?: SeverityLabel;
  minSeverity?: number;
}

export interface PackageUpgradeReviewRequestBuildResult {
  packages: UpgradeReviewPackageRequest[];
  options: PackageUpgradeReviewOptions;
}

const DEFAULT_CHANGELOG_LIMIT = 20;
export const PACKAGE_UPGRADE_REVIEW_MAX_PACKAGES = 30;

/** Arguments for the `target`/`from`/`to` form, shared with `code_diff`. */
export interface UpgradeReviewTargetArgs {
  target?: string;
  from?: string;
  to?: string;
  registry?: string;
  packageName?: string;
  currentVersion?: string;
  targetVersion?: string;
  hasPackages: boolean;
}

export const UPGRADE_REVIEW_FORM_MESSAGE =
  "Pass one form: target, registry/package_name/current_version/target_version, or packages[].";
export const UPGRADE_REVIEW_TARGET_MESSAGE =
  "target must be a package such as npm:zod with from and to, or a range such as npm:zod@4.3.6..4.4.3.";

/** Whether any batch row has a value; blank rows from harnesses are ignored. */
export function hasUpgradeReviewRows(
  rows: ReadonlyArray<Record<string, string | undefined>> | undefined,
): boolean {
  return (rows ?? []).some((row) => Object.values(row).some(hasNonBlankValue));
}

/**
 * Expand the single `target` form into structured fields. Agents reuse the
 * argument shapes of other tools: `code_diff`'s unversioned `target` with
 * `from`/`to`, and `pkg_changelog`'s `target` range `npm:zod@4.3.6..4.4.3`.
 * Accept both instead of failing the call. Returns null when the form is not
 * used.
 */
export function expandUpgradeReviewTarget(args: UpgradeReviewTargetArgs): {
  registry: string;
  packageName: string;
  currentVersion: string;
  targetVersion: string;
} | null {
  const used = [args.target, args.from, args.to].some(hasNonBlankValue);
  if (!used) return null;
  const structured = [
    args.registry,
    args.packageName,
    args.currentVersion,
    args.targetVersion,
  ].some(hasNonBlankValue);
  if (structured || args.hasPackages) {
    throw new InvalidPackageSpecError(UPGRADE_REVIEW_FORM_MESSAGE);
  }
  const target = args.target?.trim() ?? "";
  const colon = target.indexOf(":");
  const operand = colon > 0 ? target.slice(colon + 1) : "";
  const at = operand.lastIndexOf("@");
  if (at <= 0) {
    if (!operand)
      throw new InvalidPackageSpecError(UPGRADE_REVIEW_TARGET_MESSAGE);
    return {
      registry: target.slice(0, colon),
      packageName: operand,
      currentVersion: args.from ?? "",
      targetVersion: args.to ?? "",
    };
  }
  const [from, to, extra] = operand.slice(at + 1).split("..");
  const endpoints = [args.from, args.to].some(hasNonBlankValue);
  if (endpoints || extra !== undefined || !from?.trim() || !to?.trim()) {
    throw new InvalidPackageSpecError(UPGRADE_REVIEW_TARGET_MESSAGE);
  }
  return {
    registry: target.slice(0, colon),
    packageName: operand.slice(0, at),
    currentVersion: from,
    targetVersion: to,
  };
}

interface UpgradeReviewVersionFields {
  current: string;
  target: string;
}

export function buildPackageUpgradeReviewRequest(
  input: PackageUpgradeReviewRequestInput,
  versionFields: UpgradeReviewVersionFields = {
    current: "current_version",
    target: "target_version",
  },
): PackageUpgradeReviewRequestBuildResult {
  const batch = input.packages?.filter((pkg) => !isBlankPackageInput(pkg));
  const hasBatch = Array.isArray(batch) && batch.length > 0;
  const hasSingle =
    hasNonBlankValue(input.registry) ||
    hasNonBlankValue(input.packageName) ||
    hasNonBlankValue(input.currentVersion) ||
    hasNonBlankValue(input.targetVersion);

  if (hasBatch && hasSingle) {
    throw new InvalidPackageSpecError(
      "Pass either packages[] or registry/package_name/current_version/target_version, not both.",
    );
  }
  if (!hasBatch && !hasSingle) {
    throw new InvalidPackageSpecError(
      "Package upgrade review requires target, from and to; registry, package_name, current_version and target_version; or packages[].",
    );
  }

  const packages = hasBatch
    ? parseBatch(batch, versionFields)
    : [
        parsePackageInput(
          {
            registry: input.registry ?? "",
            packageName: input.packageName ?? "",
            currentVersion: input.currentVersion ?? "",
            targetVersion: input.targetVersion ?? "",
          },
          versionFields,
        ),
      ];

  const minSeverityLabel = resolveMinSeverityLabel(input.minSeverity);
  const hasExplicitChanges = Boolean(input.changes?.trim());
  const explicitChanges = hasExplicitChanges
    ? normaliseChangelogChanges(input.changes)
    : undefined;
  const changesSelection: UpgradeChangelogSelection =
    explicitChanges ?? "focused";
  // Injected MCP providers predating named selections still use these tiers.
  // Leave focused unfiltered for them so unassessed statements survive.
  const statementTiers: ChangelogStatementTier[] | undefined =
    changesSelection === "actionable"
      ? ["MUST_ACT"]
      : changesSelection === "important"
        ? ["MUST_ACT", "SHOULD_KNOW"]
        : undefined;
  const changelogView =
    input.verbose === true && input.format === "json"
      ? "json"
      : packages.length > 1 && input.verbose !== true
        ? "triage"
        : "text";

  return {
    packages,
    options: {
      ...(input.verbose ? { verbose: true } : {}),
      changelogView,
      changesSelection,
      explicitChanges,
      statementTiers,
      includeTransitiveSecurity: input.includeTransitiveSecurity !== false,
      includeDependencyIssues: input.includeDependencyIssues === true,
      includeDependencyChanges: true,
      changelogLimit: DEFAULT_CHANGELOG_LIMIT,
      minSeverityLabel,
      minSeverity:
        minSeverityLabel !== undefined && minSeverityLabel !== "low"
          ? SEVERITY_LABEL_TO_CVSS[minSeverityLabel]
          : undefined,
    },
  };
}

export function buildUpgradeDependencyProbeParams(
  pkg: UpgradeReviewPackageRequest,
  version: string,
  options: PackageUpgradeReviewOptions,
): PackageUpgradeDependencyProbeParams {
  return {
    registry: pkg.registry,
    packageName: pkg.packageName,
    version,
    minSeverity: options.minSeverity,
    includeGroups: true,
    includeTransitiveSecurity: options.includeTransitiveSecurity,
    includeDependencyIssues: options.includeDependencyIssues,
    includeDependencyChanges: options.includeDependencyChanges,
  };
}

function hasNonBlankValue(value: string | undefined): boolean {
  return value !== undefined && value.trim().length > 0;
}

function isBlankPackageInput(input: UpgradeReviewPackageInput): boolean {
  return !(
    hasNonBlankValue(input.registry) ||
    hasNonBlankValue(input.packageName) ||
    hasNonBlankValue(input.currentVersion) ||
    hasNonBlankValue(input.targetVersion)
  );
}

function parseBatch(
  packages: UpgradeReviewPackageInput[] | undefined,
  versionFields: UpgradeReviewVersionFields,
): UpgradeReviewPackageRequest[] {
  if (!Array.isArray(packages) || packages.length === 0) {
    throw new InvalidPackageSpecError(
      "packages[] must contain at least one upgrade.",
    );
  }
  if (packages.length > PACKAGE_UPGRADE_REVIEW_MAX_PACKAGES) {
    throw new InvalidPackageSpecError(
      `packages[] must contain at most ${PACKAGE_UPGRADE_REVIEW_MAX_PACKAGES} upgrades.`,
    );
  }
  return packages.map((pair) => parsePackageInput(pair, versionFields));
}

function parsePackageInput(
  input: UpgradeReviewPackageInput,
  versionFields: UpgradeReviewVersionFields,
): UpgradeReviewPackageRequest {
  const registryArg = parsePkgseerRegistryArg(input.registry);
  if (!registryArg) {
    throw new UnsupportedRegistryError(input.registry.trim().toLowerCase());
  }
  const packageName = input.packageName?.trim() ?? "";
  if (packageName.length === 0) {
    throw new InvalidPackageSpecError("Package name is required.");
  }
  const registry = toPkgseerRegistry(registryArg);
  const currentVersion = normaliseVersion(
    input.currentVersion,
    versionFields.current,
    registry,
  );
  const targetVersion = normaliseVersion(
    input.targetVersion,
    versionFields.target,
    registry,
  );
  return {
    registry,
    registryLabel: registryArg,
    packageName,
    currentVersion,
    targetVersion,
  };
}

function normaliseVersion(
  raw: string | undefined,
  fieldName: string,
  registry: PkgseerRegistry,
): string {
  const version = normalisePackageVersion(raw, registry, {
    rejectLeadingV: true,
    fieldName,
  });
  if (version === undefined) {
    throw new InvalidPackageSpecError(`${fieldName} is required.`);
  }
  if (/[:@]|\.\./u.test(version)) {
    throw new InvalidPackageSpecError(
      `Invalid ${fieldName}. Pass a bare version, for example '1.2.3'.`,
    );
  }
  return version;
}

function resolveMinSeverityLabel(
  raw: string | undefined,
): SeverityLabel | undefined {
  if (raw === undefined) return undefined;
  const lower = raw.trim().toLowerCase();
  if (lower.length === 0) return undefined;
  if (
    lower === "low" ||
    lower === "medium" ||
    lower === "high" ||
    lower === "critical"
  ) {
    return lower;
  }
  throw new InvalidPackageSpecError(
    `Unsupported min_severity '${raw}'. Expected one of: low, medium, high, critical.`,
  );
}

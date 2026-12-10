import type {
  ResolveTargetReference,
  ResolveTargetResult,
  ResolveTargetTarget,
} from "@githits/core-internal";
import { colorize, dim, highlight } from "./colors.js";
import { formatCompactNumber } from "./format-number.js";
import { formatRepositoryTarget } from "./repository-target.js";
import { shellQuote } from "./shell-quote.js";
import { sanitizeTerminalText, wrapTerminalProse } from "./terminal-text.js";
import { terminalWidth } from "./terminal-width.js";

export interface ResolveTargetCandidatePayload {
  target: string;
  canonicalKey?: string;
  name?: string;
  kind: string;
  confidence?: string;
  direct: boolean;
  groupKey?: string;
  description?: string;
  registry?: string;
  packageName?: string;
  latestVersion?: string;
  latestVersionMaliciousStatus?: string;
  latestVersionMaliciousEvidence?: ResolveTargetMaliciousEvidencePayload;
  repositoryUrl?: string;
  repositoryOwner?: string;
  repositoryName?: string;
  stars?: number;
  downloadsLastMonth?: number;
  downloadsTotal?: number;
  documentationUrl?: string;
  matchedAliases?: string[];
  docsAvailable?: boolean;
  codeAvailable?: boolean;
  nameSimilarity?: number;
  docsPageCount?: number;
  codeFileCount?: number;
  license?: string;
  matchTier?: number;
  score?: number;
}

export interface ResolveTargetMaliciousAdvisoryPayload {
  osvId: string;
  classificationReasons: string[];
}

export interface ResolveTargetMaliciousEvidencePayload {
  advisories: ResolveTargetMaliciousAdvisoryPayload[];
  totalCount: number;
  truncated: boolean;
}

export interface ResolveTargetPayload {
  best?: string;
  ambiguous: boolean;
  ambiguousReason?: string;
  candidates: ResolveTargetCandidatePayload[];
  protectedMatches: string[];
  targetsTruncated: boolean;
}

/** Build the stable, non-duplicating JSON projection used by CLI and MCP. */
export function buildResolveTargetSuccessPayload(
  result: ResolveTargetResult,
): ResolveTargetPayload {
  const candidates = result.targets.map(projectTarget);
  const payload: ResolveTargetPayload = {
    ambiguous: result.ambiguous,
    candidates,
    protectedMatches: dedupeTargets(result.protectedMatches).map(
      (target) => target.searchTarget,
    ),
    targetsTruncated: result.targetsTruncated,
  };
  if (result.best) payload.best = result.best.searchTarget;
  if (result.ambiguous) {
    payload.ambiguousReason = result.ambiguousReason.toLowerCase();
  }
  return payload;
}

function projectTarget(
  target: ResolveTargetTarget,
): ResolveTargetCandidatePayload {
  const payload: ResolveTargetCandidatePayload = {
    target: target.searchTarget,
    kind: target.kind.toLowerCase(),
    direct: target.match !== undefined,
  };
  if (target.canonicalKey !== target.searchTarget)
    payload.canonicalKey = target.canonicalKey;
  assign(payload, "confidence", target.match?.confidence.toLowerCase());
  assign(payload, "groupKey", target.groupKey);
  assign(payload, "name", target.displayName);
  assign(payload, "description", target.description);
  assign(payload, "registry", target.registry?.toLowerCase());
  assign(payload, "packageName", target.packageName);
  assign(payload, "latestVersion", target.latestVersion);
  assign(
    payload,
    "latestVersionMaliciousStatus",
    target.latestVersionMaliciousStatus.toLowerCase(),
  );
  if (target.latestVersionMaliciousEvidence) {
    payload.latestVersionMaliciousEvidence = {
      advisories: target.latestVersionMaliciousEvidence.advisories.map(
        (advisory) => ({
          osvId: advisory.osvId,
          classificationReasons: advisory.classificationReasons.map((reason) =>
            reason.toLowerCase(),
          ),
        }),
      ),
      totalCount: target.latestVersionMaliciousEvidence.totalCount,
      truncated: target.latestVersionMaliciousEvidence.truncated,
    };
  }
  assign(payload, "repositoryUrl", target.repositoryUrl);
  assign(payload, "repositoryOwner", target.repositoryOwner);
  assign(payload, "repositoryName", target.repositoryName);
  assign(payload, "stars", target.stars);
  assign(payload, "downloadsLastMonth", target.downloadsLastMonth);
  assign(payload, "downloadsTotal", target.downloadsTotal);
  assign(payload, "documentationUrl", target.documentationUrl);
  assign(payload, "matchedAliases", target.match?.matchedAliases);
  assign(payload, "docsAvailable", target.docsAvailable);
  assign(payload, "codeAvailable", target.codeAvailable);
  assign(payload, "nameSimilarity", target.match?.nameSimilarity);
  assign(payload, "docsPageCount", target.docsPageCount);
  assign(payload, "codeFileCount", target.codeFileCount);
  assign(payload, "license", target.license);
  assign(payload, "matchTier", target.match?.matchTier);
  assign(payload, "score", target.match?.score);
  return payload;
}

export interface FormatResolveTargetTerminalOptions {
  name: string;
  query?: string;
  verbose?: boolean;
  useColors?: boolean;
  width?: number;
}

export interface ResolveTargetGroup {
  groupKey?: string;
  targets: ResolveTargetTarget[];
}

export interface ResolveTargetEvidenceOptions {
  stars: boolean;
  downloads: boolean;
  repository: boolean;
  license: boolean;
  docs: boolean;
  code: boolean;
  nameSimilarity: boolean;
}

export type ResolveTargetEvidencePlan = (
  target: ResolveTargetTarget,
) => ResolveTargetEvidenceOptions;

/** Preserve backend order while combining only contiguous equal non-null keys. */
export function groupResolveTargets(
  targets: readonly ResolveTargetTarget[],
): ResolveTargetGroup[] {
  const groups: ResolveTargetGroup[] = [];
  for (const target of targets) {
    const previous = groups.at(-1);
    if (
      target.groupKey !== undefined &&
      previous?.groupKey === target.groupKey
    ) {
      previous.targets.push(target);
    } else {
      groups.push({
        ...(target.groupKey !== undefined ? { groupKey: target.groupKey } : {}),
        targets: [target],
      });
    }
  }
  return groups;
}

/**
 * Build a group-scoped resolver that assigns project evidence to its clearest
 * target lane. Package and repository code snapshots remain identity-scoped,
 * while packages retain projected repository/site evidence only when the
 * corresponding target is absent.
 */
export function buildResolveTargetEvidencePlan(
  targets: readonly ResolveTargetTarget[],
  includeNameSimilarity = false,
): ResolveTargetEvidencePlan {
  const hasRepositoryTarget = targets.some(
    (target) => target.kind === "REPOSITORY",
  );
  const hasSiteTarget = targets.some((target) => target.kind === "SITE");
  const hasPackageLicense = targets.some(
    (target) =>
      target.kind === "PACKAGE" && formatLicense(target.license) !== undefined,
  );

  return (target: ResolveTargetTarget): ResolveTargetEvidenceOptions => {
    switch (target.kind) {
      case "PACKAGE":
        return {
          stars: !hasRepositoryTarget,
          downloads: true,
          repository: !hasRepositoryTarget,
          license: true,
          docs: !hasSiteTarget,
          code: true,
          nameSimilarity: includeNameSimilarity,
        };
      case "REPOSITORY":
        return {
          stars: true,
          downloads: false,
          repository: false,
          license: !hasPackageLicense,
          docs: false,
          code: true,
          nameSimilarity: includeNameSimilarity,
        };
      case "SITE":
        return {
          stars: false,
          downloads: false,
          repository: false,
          license: false,
          docs: true,
          code: false,
          nameSimilarity: includeNameSimilarity,
        };
      default:
        return {
          stars: true,
          downloads: true,
          repository: true,
          license: true,
          docs: true,
          code: true,
          nameSimilarity: includeNameSimilarity,
        };
    }
  };
}

/**
 * Decide whether consumers may offer the best target as a direct next action.
 * Identity must be non-ambiguous uppercase EXACT/HIGH, and the matching full
 * candidate must carry CLEAR or NOT_APPLICABLE malicious-content evidence.
 */
export function isResolveTargetActionable(
  result: Pick<ResolveTargetResult, "ambiguous" | "best" | "targets">,
): boolean {
  return (
    isResolveTargetIdentityActionable(result) &&
    isLatestVersionMaliciousStatusActionable(
      findResolveTargetBestTarget(result)?.latestVersionMaliciousStatus,
    )
  );
}

/** Render a compact result with confidence-appropriate follow-up guidance. */
export function formatResolveTargetTerminal(
  result: ResolveTargetResult,
  options: FormatResolveTargetTerminalOptions,
): string {
  const width = Math.max(20, options.width ?? 80);
  if (!result.best) {
    return `${[
      ...wrapTerminalProse(
        `No targets found for '${sanitizeTerminalText(options.name)}'.`,
        width,
      ),
      ...wrapTerminalProse(
        "Check the spelling or adjust --registry filters; --query, --prefer-kind, and --intent-hint only rank existing candidates.",
        width,
      ),
    ].join("\n")}\n`;
  }
  const useColors = options.useColors ?? false;
  const actionable = isResolveTargetActionable(result);
  const identityActionable = isResolveTargetIdentityActionable(result);
  const bestTarget = findResolveTargetBestTarget(result);
  const blockedBest = identityActionable && !actionable;
  const lines: string[] = [];
  if (result.ambiguous) {
    lines.push(
      ...wrapTerminalProse(ambiguityMessage(result.ambiguousReason), width),
    );
  }
  const hasBlockedDirectTarget = result.targets.some(
    (target) =>
      target.match !== undefined &&
      !isLatestVersionMaliciousStatusActionable(
        target.latestVersionMaliciousStatus,
      ),
  );
  lines.push(formatResolveTargetCandidates(result, options).trimEnd());

  const query = sanitizeTerminalText(options.query?.trim() || "<query>");
  const warning = (message: string): void => {
    lines.push(
      "",
      ...wrapTerminalProse(`Warning: ${message}`, width).map((line) =>
        colorize(line, "red", useColors),
      ),
    );
  };
  if (blockedBest) {
    if (!bestTarget) {
      warning(
        "Malicious-content status is unavailable for the best match. Do not use this target.",
      );
    }
  } else if ((result.ambiguous || !actionable) && hasBlockedDirectTarget) {
    warning(
      "Some candidates are not actionable. Narrow the result before continuing.",
    );
  } else {
    const source =
      actionable && result.best.kind === "SITE" ? " --source docs" : "";
    const target = actionable
      ? sanitizeTerminalText(result.best.searchTarget)
      : "<target>";
    const command = `githits search ${shellQuote(query)} --in ${shellQuote(target)}${source}`;
    const lead = result.ambiguous
      ? "Next after choosing:"
      : actionable
        ? "Next:"
        : "Next: narrow the name or filters, or explicitly choose a candidate before running";
    lines.push("");
    if (terminalWidth(`${lead} ${command}`) <= width) {
      lines.push(`${lead} ${command}`);
    } else {
      lines.push(...wrapTerminalProse(lead, width), `  ${command}`);
    }
  }
  return `${lines.join("\n")}\n`;
}

/** Render provider-ordered candidates without selecting a target or a next tool. */
export function formatResolveTargetCandidates(
  result: ResolveTargetResult,
  options: Pick<
    FormatResolveTargetTerminalOptions,
    "useColors" | "verbose" | "width"
  > = {},
): string {
  if (result.targets.length === 0) return "";
  const useColors = options.useColors ?? false;
  const width = Math.max(20, options.width ?? 80);
  const protectedKeys = new Set(result.protectedMatches.map(targetKey));
  const groups = groupResolveTargets(result.targets);
  const lines: string[] = ["Targets:"];
  lines.push(
    ...groups.flatMap((group, index) =>
      formatTerminalGroup(
        group,
        index + 1,
        protectedKeys,
        useColors,
        options.verbose === true,
        width,
      ),
    ),
  );
  if (result.targetsTruncated) {
    lines.push(
      "",
      ...wrapTerminalProse(
        "Note: Additional related targets were omitted; direct matches are complete.",
        width,
      ).map((line) => dim(line, useColors)),
    );
  }
  const evidenceNotes = formatResolveTargetEvidenceNotes(
    result.targets,
    options.verbose === true,
  );
  if (evidenceNotes.length > 0)
    lines.push(
      "",
      ...evidenceNotes.flatMap((note) => wrapTerminalProse(note, width)),
    );

  return `${lines.join("\n")}\n`;
}

const KNOWN_CONFIDENCE_VALUES = new Set(["exact", "high", "medium", "low"]);
const KNOWN_KIND_VALUES = new Set(["package", "repository", "site"]);

function formatTerminalTarget(
  target: ResolveTargetTarget,
  useColors: boolean,
): string {
  const kind = target.kind.toLowerCase();
  const knownKind = KNOWN_KIND_VALUES.has(kind) ? kind : "target";
  const identity = highlight(
    sanitizeTerminalText(target.searchTarget),
    useColors,
  );
  const fields = target.match
    ? [`${identity} [${formatConfidence(target.match.confidence)}]`, knownKind]
    : [identity, `related ${knownKind}`];
  return fields.join(" · ");
}

function formatTerminalGroup(
  group: ResolveTargetGroup,
  groupNumber: number,
  protectedKeys: ReadonlySet<string>,
  useColors: boolean,
  includeNameSimilarity: boolean,
  width: number,
): string[] {
  const [lead, ...members] = group.targets;
  if (!lead) return [];
  const evidencePlan = buildResolveTargetEvidencePlan(
    group.targets,
    includeNameSimilarity,
  );
  const lines = [
    `  ${groupNumber}. ${formatTerminalTargetLine(lead, evidencePlan(lead), protectedKeys, useColors)}`,
    ...formatTerminalTargetDetails(lead, "     ", useColors, width),
  ];
  if (members.length > 0) lines.push("     Related targets:");
  for (const member of members) {
    lines.push(
      `       ${formatTerminalTargetLine(member, evidencePlan(member), protectedKeys, useColors)}`,
      ...formatTerminalTargetDetails(member, "         ", useColors, width),
    );
  }
  return lines;
}

function formatTerminalTargetLine(
  target: ResolveTargetTarget,
  evidenceOptions: ResolveTargetEvidenceOptions,
  protectedKeys: ReadonlySet<string>,
  useColors: boolean,
): string {
  const evidence = formatResolveTargetEvidence(target, evidenceOptions);
  return `${formatTerminalTarget(target, useColors)}${formatProtectedMarker(target, protectedKeys)}${evidence ? ` · ${evidence}` : ""}`;
}

function formatProtectedMarker(
  target: ResolveTargetTarget,
  protectedKeys: ReadonlySet<string>,
): string {
  return protectedKeys.has(targetKey(target))
    ? " · protected exact-name match"
    : "";
}

function formatTerminalTargetDetails(
  target: ResolveTargetTarget,
  indent: string,
  useColors: boolean,
  width: number,
): string[] {
  const lines: string[] = [];
  const description = compactResolveTargetDescription(target.description);
  if (description) {
    lines.push(
      ...wrapTerminalProse(`${indent}${description}`, width, indent).map(
        (line) => dim(line, useColors),
      ),
    );
  }
  const maliciousWarning = formatLatestVersionMaliciousStatus(
    target.latestVersionMaliciousStatus,
    target.latestVersionMaliciousEvidence,
  );
  if (maliciousWarning) {
    lines.push(
      ...wrapTerminalProse(
        `${indent}Warning: ${maliciousWarning}`,
        width,
        indent,
      ).map((line) => colorize(line, "red", useColors)),
    );
  }
  return lines;
}

function formatConfidence(value: string): string {
  const confidence = value.toLowerCase();
  return KNOWN_CONFIDENCE_VALUES.has(confidence) ? confidence : "unknown";
}

export function formatResolveTargetEvidence(
  target: ResolveTargetTarget,
  options: ResolveTargetEvidenceOptions,
): string {
  const fields: string[] = [];
  if (options.stars && target.stars !== undefined) {
    fields.push(`${formatCompactNumber(target.stars)} stars`);
  }
  if (options.downloads && target.downloadsLastMonth !== undefined) {
    fields.push(
      `${formatCompactNumber(target.downloadsLastMonth)} downloads/mo`,
    );
  } else if (options.downloads && target.downloadsTotal !== undefined) {
    fields.push(`${formatCompactNumber(target.downloadsTotal)} downloads`);
  }
  if (options.repository && target.kind === "PACKAGE" && target.repositoryUrl) {
    fields.push(`repo ${compactRepositoryUrl(target.repositoryUrl)}`);
  }
  const license = options.license ? formatLicense(target.license) : undefined;
  if (license) fields.push(`license ${license}`);
  const docs =
    options.docs && target.kind === "SITE" && !target.docsAvailable
      ? "docs: crawled on demand"
      : formatDocsAvailability(
          target.docsAvailable,
          target.docsPageCount,
          options.docs && target.kind !== "REPOSITORY",
        );
  if (docs) fields.push(docs);
  const code = formatResolveTargetCodeAvailability(
    target,
    options.code && target.kind !== "SITE",
  );
  if (code) fields.push(code);
  const nameSimilarity = options.nameSimilarity
    ? formatResolveTargetNameSimilarity(target.match?.nameSimilarity)
    : undefined;
  if (nameSimilarity) fields.push(nameSimilarity);
  return fields.map(sanitizeTerminalText).join(" · ");
}

/** Describe code evidence at the resolved identity's actual scope. */
function formatResolveTargetCodeAvailability(
  target: ResolveTargetTarget,
  applicable = true,
): string | undefined {
  if (!applicable || !target.codeAvailable) return undefined;
  const scope =
    target.kind === "PACKAGE"
      ? "indexed package snapshot"
      : target.kind === "REPOSITORY"
        ? "indexed repository snapshot"
        : "indexed code snapshot";
  return target.codeFileCount === undefined
    ? scope
    : `${scope} (${formatCompactNumber(target.codeFileCount)} files)`;
}

/** Format the backend's fractional lexical signal as a whole percentage. */
function formatResolveTargetNameSimilarity(
  value: number | undefined,
): string | undefined {
  return value === undefined
    ? undefined
    : `${Math.round(value * 100)}% name similarity`;
}

/** Explain resolver evidence without treating either signal as decisive. */
export function formatResolveTargetEvidenceNotes(
  targets: readonly ResolveTargetTarget[],
  includeNameSimilarity = false,
): string[] {
  const notes: string[] = [];
  if (
    includeNameSimilarity &&
    targets.some((target) => target.match?.nameSimilarity !== undefined)
  ) {
    notes.push(
      "Name similarity is coarse lexical support; candidate order follows broader backend policy.",
    );
  }
  return notes;
}

function formatLicense(value: string | undefined): string | undefined {
  const license = sanitizeTerminalText(value ?? "").trim();
  if (!license) return undefined;
  return license === "mit" ? "MIT" : license;
}

function formatDocsAvailability(
  available: boolean,
  count: number | undefined,
  applicable: boolean,
): string | undefined {
  if (!applicable || !available) return undefined;
  if (count !== undefined) {
    return `docs ${formatCompactNumber(count)} pages`;
  }
  return "docs available";
}

/** Return concise warning copy only for a non-actionable backend decision. */
export function formatLatestVersionMaliciousStatus(
  status: string | undefined,
  evidence?: ResolveTargetTarget["latestVersionMaliciousEvidence"],
): string | undefined {
  switch (status) {
    case "AFFECTED":
      return withMaliciousEvidence(
        "Malicious content affects the latest version",
        "Do not use the latest version. Verify another version against the linked evidence.",
        evidence,
        false,
      );
    case "UNKNOWN":
      return withMaliciousEvidence(
        "Malicious-content status is uncertain",
        "Verify the advisory details before using this version.",
        evidence,
        true,
      );
    case "CLEAR":
    case "NOT_APPLICABLE":
    case undefined:
      return undefined;
    default:
      return `Unrecognized malicious-content status: ${sanitizeTerminalText(status)}. Do not use this target.`;
  }
}

function withMaliciousEvidence(
  message: string,
  guidance: string,
  evidence: ResolveTargetTarget["latestVersionMaliciousEvidence"],
  includeReasons: boolean,
): string {
  if (!evidence || evidence.advisories.length === 0) {
    return `${message}. ${guidance}`;
  }

  const details = evidence.advisories.map((advisory) => {
    const id = sanitizeTerminalText(advisory.osvId);
    const reasons = includeReasons
      ? formatMaliciousClassificationReasons(advisory.classificationReasons)
      : undefined;
    const label = reasons ? `${id} (${reasons})` : id;
    return `${label}: https://osv.dev/vulnerability/${encodeURIComponent(advisory.osvId)}`;
  });
  const omitted = evidence.totalCount - evidence.advisories.length;
  if (evidence.truncated && omitted > 0) details.push(`+${omitted} more`);
  return `${message} — ${details.join("; ")}. ${guidance}`;
}

const MALICIOUS_CLASSIFICATION_REASON_LABELS: Readonly<Record<string, string>> =
  {
    AFFECTED_VERSION_RANGE_MATCH: "affected range matched",
    MISSING_DISPLAYED_VERSION: "latest version missing",
    INVALID_DISPLAYED_VERSION: "latest version invalid",
    MISSING_AFFECTED_RANGES: "affected ranges missing",
    EMPTY_AFFECTED_RANGES: "affected ranges empty",
    INVALID_AFFECTED_RANGE: "affected range invalid",
  };

function formatMaliciousClassificationReasons(
  reasons: readonly string[],
): string | undefined {
  if (reasons.length === 0) return undefined;
  return reasons
    .map(
      (reason) =>
        MALICIOUS_CLASSIFICATION_REASON_LABELS[reason] ??
        `unrecognized reason ${sanitizeTerminalText(reason)}`,
    )
    .join(", ");
}

export function isResolveTargetIdentityActionable(
  result: Pick<ResolveTargetResult, "ambiguous" | "best">,
): boolean {
  return (
    !result.ambiguous &&
    result.best !== undefined &&
    (result.best.confidence === "EXACT" || result.best.confidence === "HIGH")
  );
}

export function isLatestVersionMaliciousStatusActionable(
  status: string | undefined,
): boolean {
  return status === "CLEAR" || status === "NOT_APPLICABLE";
}

export function findResolveTargetBestTarget(
  result: Pick<ResolveTargetResult, "best" | "targets">,
): ResolveTargetTarget | undefined {
  if (!result.best) return undefined;
  const best = result.best;
  return result.targets.find(
    (target) =>
      target.kind === best.kind && target.canonicalKey === best.canonicalKey,
  );
}

function compactRepositoryUrl(value: string): string {
  return sanitizeTerminalText(formatRepositoryTarget(value));
}

function ambiguityMessage(reason: string): string {
  switch (reason) {
    case "DUPLICATE_EXACT_NAME":
      return "Ambiguous: multiple exact package names match; narrow with --registry.";
    case "CLOSE_CANDIDATES":
      return "Ambiguous: top candidates are equally plausible; review before use.";
    case "LOW_CONFIDENCE":
      return "Ambiguous: only low-confidence matches were found; review before use.";
    default:
      return "Ambiguous: review the candidates below before use.";
  }
}

export function compactResolveTargetDescription(
  value: string | undefined,
): string | undefined {
  const normalized = sanitizeTerminalText((value ?? "").replace(/\s+/g, " "))
    .replace(/\s+/g, " ")
    .trim();
  if (!normalized) return undefined;
  return normalized.length > 240
    ? `${normalized.slice(0, 237).trimEnd()}...`
    : normalized;
}

function dedupeTargets<Target extends ResolveTargetReference>(
  candidates: Target[],
): Target[] {
  const seen = new Set<string>();
  return candidates.filter((candidate) => {
    const key = targetKey(candidate);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function targetKey(
  candidate: Pick<ResolveTargetReference, "kind" | "canonicalKey">,
): string {
  return `${candidate.kind}:${candidate.canonicalKey}`;
}

function assign<Key extends keyof ResolveTargetCandidatePayload>(
  target: ResolveTargetCandidatePayload,
  key: Key,
  value: ResolveTargetCandidatePayload[Key] | undefined,
): void {
  if (value !== undefined) target[key] = value;
}

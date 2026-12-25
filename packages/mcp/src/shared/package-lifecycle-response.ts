import type { ReportLifecycle, UpstreamSupport } from "@githits/core-internal";
import { toIsoDate } from "./format-date.js";
import { wrapTerminalProse, wrapText } from "./terminal-text.js";

export interface LeanLifecycleFinding {
  kind: string;
  /** Release scope is implicit in the overview header. */
  scope?: string;
  reason?: string;
  reasonTruncated?: true;
  /** Publisher advice, not a verified upgrade recommendation. */
  replacement?: string;
  source?: string;
  sourceVersion?: string;
  observedAt?: string;
  reasonCodes?: string[];
}

export interface LeanLifecycleWarning {
  classification: string;
  reason?: string;
  reasonTruncated?: true;
}

export interface LeanPackageLifecycle {
  upstreamSupport?: UpstreamSupport;
  findings?: LeanLifecycleFinding[];
  retainedWarnings?: LeanLifecycleWarning[];
  contentSafety?: { filtered: true };
}

/** Keep the same user-facing warning shape, adding source evidence only when requested. */
export function buildLifecyclePayload(
  lifecycle: ReportLifecycle | undefined,
  verbose = false,
): LeanPackageLifecycle | undefined {
  if (!lifecycle) return undefined;
  const findings = lifecycle.findings.map((finding): LeanLifecycleFinding => {
    const replacement = finding.replacement?.trim();
    const reasonFields = lifecycleReason(finding.reason, verbose);
    return {
      kind: finding.kind,
      ...(finding.scope !== "RELEASE" ? { scope: finding.scope } : {}),
      ...reasonFields,
      ...(replacement &&
      !reasonMentionsReplacement(reasonFields.reason, replacement)
        ? { replacement }
        : {}),
      ...(verbose
        ? {
            ...(finding.source ? { source: finding.source } : {}),
            ...(finding.sourceVersion
              ? { sourceVersion: finding.sourceVersion }
              : {}),
            ...(finding.observedAt ? { observedAt: finding.observedAt } : {}),
            ...(finding.reasonCodes?.length
              ? { reasonCodes: finding.reasonCodes }
              : {}),
          }
        : {}),
    };
  });
  const retainedWarnings = lifecycle.retainedWarnings.map(
    (warning): LeanLifecycleWarning => ({
      classification: warning.classification,
      ...lifecycleReason(warning.reason, verbose),
    }),
  );
  if (
    findings.length === 0 &&
    retainedWarnings.length === 0 &&
    !lifecycle.upstreamSupport
  )
    return undefined;
  let upstreamSupport = lifecycle.upstreamSupport;
  if (!verbose && upstreamSupport?.statusEvidence) {
    const { statusEvidence, ...support } = upstreamSupport;
    upstreamSupport = statusEvidence.length
      ? {
          ...support,
          statusEvidence: statusEvidence.map(
            ({ source, observedAt, status }) => ({
              source,
              observedAt,
              status,
            }),
          ),
        }
      : support;
  }
  return {
    ...(upstreamSupport ? { upstreamSupport } : {}),
    ...(findings.length > 0 ? { findings } : {}),
    ...(retainedWarnings.length > 0 ? { retainedWarnings } : {}),
    ...(lifecycle.contentSafety.filtered
      ? { contentSafety: { filtered: true } }
      : {}),
  };
}

/** Avoid repeating a publisher package name without matching inside other words. */
function reasonMentionsReplacement(
  reason: string | undefined,
  replacement: string,
): boolean {
  if (!reason) return false;
  const escaped = replacement.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(
    `(?:^|[^\\p{L}\\p{N}@._/~+-])${escaped}(?=$|[^\\p{L}\\p{N}@._/~+-]|\\.(?=\\s|$))`,
    "u",
  ).test(reason);
}

/**
 * Compact output keeps a publisher reason of up to about four wrapped lines
 * whole. Most registry deprecation reasons are shorter; npm's longest common
 * ones (tar, glob) are about 240 characters.
 */
export const FULL_REASON_LIMIT = 320;
/**
 * A longer reason is cut to about three lines, so the cut always saves more
 * than the pointer to verbose output costs.
 */
export const CUT_REASON_LIMIT = 240;

function lifecycleReason(
  reason: string | null | undefined,
  verbose: boolean,
): {
  reason?: string;
  reasonTruncated?: true;
} {
  if (!reason?.trim()) return {};
  if (verbose) return { reason };
  const normalized = reason.replace(/\s+/g, " ").trim();
  const shortened = shortenReason(normalized);
  return shortened
    ? { reason: shortened, reasonTruncated: true }
    : { reason: normalized };
}

/**
 * Cuts a long reason at its last sentence end within `CUT_REASON_LIMIT`, or
 * else at its last word boundary with `...`. Returns undefined when the reason
 * is short enough or has no boundary to cut at.
 */
export function shortenReason(normalized: string): string | undefined {
  const characters = Array.from(normalized);
  if (characters.length <= FULL_REASON_LIMIT) return undefined;
  // A boundary is a space; the character before it may end a sentence.
  let sentence = -1;
  let word = -1;
  for (let index = 1; index <= CUT_REASON_LIMIT; index++) {
    if (characters[index] !== " ") continue;
    word = index;
    if (endsSentence(characters.slice(0, index).join(""))) sentence = index;
  }
  if (sentence > 0) return characters.slice(0, sentence).join("");
  if (word < 0) return undefined;
  const head = characters
    .slice(0, word)
    .join("")
    .replace(/[\s,;:-]+$/u, "");
  return `${head}...`;
}

/** Abbreviations whose final period does not end a sentence. */
const ABBREVIATIONS = new Set(["e.g.", "i.e.", "etc.", "vs.", "cf."]);

/** Whether `head`, the text before a space, ends a sentence. */
function endsSentence(head: string): boolean {
  if (!/[.!?]$/.test(head)) return false;
  const word = head
    .slice(head.lastIndexOf(" ") + 1)
    // Alphabetic, as in Rust, so letter numbers such as "Ⅰ" stay in the word.
    .replace(/^[^\p{Alphabetic}]+/u, "")
    .toLowerCase();
  return !ABBREVIATIONS.has(word);
}

/** Inline pointer after a shortened reason, in the surface's own spelling. */
function fullReasonPointer(surface: LifecycleTextSurface): string {
  return `Full reason: ${surface === "cli" ? "--verbose" : "verbose=true"}.`;
}

export type LifecycleTextSurface = "cli" | "mcp";

/** Preserve copyable source and publisher URLs while wrapping ordinary long words. */
function wrapLifecycleText(text: string, width: number): string[] {
  return /https?:\/\//.test(text)
    ? wrapTerminalProse(text.replace(/\s+/g, " "), width)
    : wrapText(text, width).split("\n");
}

/** Default text shows concise warnings; verbose expands publisher/source evidence. */
export function formatCompactLifecycle(
  lifecycle: LeanPackageLifecycle | undefined,
  width: number,
  surface: LifecycleTextSurface,
): string {
  if (!lifecycle) return "";
  const lines: string[] = [];
  const append = (label: string, detail: string, truncated = false): void => {
    let text = detail ? `${label}: ${detail}` : `${label}.`;
    if (truncated)
      text = `${/[.!?]$/.test(text) ? text : `${text}.`} ${fullReasonPointer(surface)}`;
    lines.push(
      wrapLifecycleText(text, Math.max(1, width - 2))
        .map((line, index) => `${index === 0 ? "" : "  "}${line}`)
        .join("\n"),
    );
  };
  for (const finding of lifecycle.findings ?? []) {
    const details = [finding.reason];
    if (finding.replacement)
      details.push(`publisher suggests ${finding.replacement}`);
    append(
      lifecycleFindingLabel(finding.kind, finding.scope),
      details.filter(Boolean).join("; "),
      finding.reasonTruncated,
    );
  }
  for (const warning of lifecycle.retainedWarnings ?? []) {
    const classification =
      warning.classification === "LEGACY_UNCLASSIFIED"
        ? "unclassified"
        : warning.classification;
    append(
      `Publisher warning (${classification})`,
      warning.reason ?? "",
      warning.reasonTruncated,
    );
  }
  if (lines.length > 0 && lifecycle.contentSafety?.filtered)
    lines.push(wrapText("Publisher text filtered.", width));
  return lines.join("\n");
}

/** Express the backend's native kind and scope without repeated identity. */
function lifecycleFindingLabel(kind: string, scope?: string): string {
  const labels: Record<string, string> = {
    DEPRECATED: "Deprecated",
    RETIRED: "Retired",
    ABANDONED: "Abandoned",
    DISCONTINUED: "Discontinued",
    YANKED: "Yanked",
    PARTIALLY_YANKED: "Partially yanked",
    RETRACTED: "Retracted",
    UNLISTED: "Unlisted",
  };
  const qualifier =
    scope === "PACKAGE"
      ? " (package-wide)"
      : scope === "FILES"
        ? " (files)"
        : scope === undefined || scope === "RELEASE"
          ? ""
          : ` (${scope})`;
  return `${labels[kind] ?? kind}${qualifier}`;
}

/** Explain publisher and source evidence without internal collection diagnostics. */
export function formatLifecycle(
  lifecycle: ReportLifecycle | LeanPackageLifecycle | undefined,
  width: number,
  selectedVersion: string | undefined,
  heading = "Lifecycle",
): string {
  if (
    !lifecycle ||
    (!lifecycle.findings?.length && !lifecycle.retainedWarnings?.length)
  )
    return "";
  const lines: string[] = heading ? [heading] : [];
  const append = (text: string, indent = 0): void => {
    const prefix = " ".repeat(Math.min(indent, width - 1));
    const continuation = " ".repeat(Math.min(indent + 2, width - 1));
    const wrapped = wrapLifecycleText(text, width - continuation.length);
    lines.push(
      wrapped
        .map((line, index) => `${index === 0 ? prefix : continuation}${line}`)
        .join("\n"),
    );
  };
  for (const finding of lifecycle.findings ?? []) {
    append(lifecycleFindingLabel(finding.kind, finding.scope));
    if (finding.reason) append(`Publisher reason: ${finding.reason}`, 2);
    if (
      finding.replacement &&
      !reasonMentionsReplacement(
        finding.reason ?? undefined,
        finding.replacement,
      )
    )
      append(`Replacement suggested by publisher: ${finding.replacement}`, 2);
    const authority =
      finding.sourceVersion == null
        ? ""
        : finding.sourceVersion === selectedVersion
          ? " (selected release)"
          : ` (version ${finding.sourceVersion})`;
    if (finding.source) append(`Source: ${finding.source}${authority}`, 2);
    if (finding.observedAt && toIsoDate(finding.observedAt)) {
      const collected = new Date(finding.observedAt)
        .toISOString()
        .slice(0, 16)
        .replace("T", " ");
      append(`Collected: ${collected} UTC`, 2);
    }
    if (finding.reasonCodes?.length)
      append(`Publisher codes: ${finding.reasonCodes.join(", ")}`, 2);
  }
  for (const warning of lifecycle.retainedWarnings ?? []) {
    const classification =
      warning.classification === "LEGACY_UNCLASSIFIED"
        ? "unclassified"
        : warning.classification;
    append(
      `Publisher warning (${classification})${warning.reason ? `: ${warning.reason}` : "."}`,
    );
  }
  if (lifecycle.contentSafety?.filtered)
    append("Publisher text was filtered by the backend; it remains untrusted.");
  return lines.join("\n");
}

/** Keep last observations separate from confirmed security support. */
export function formatSecuritySupport(
  support: UpstreamSupport | null | undefined,
  width: number,
  verbose: boolean,
  overview = false,
): string {
  if (!support) return "";
  const { product, line, status, endsOn, stale } = support;
  const subject = `${product} ${line} security support`;
  const lines: string[] = [];
  if (status === "CONFLICTING") {
    lines.push(`${subject} is disputed. Sources disagree on status or dates.`);
  } else if (status === "END_OF_LIFE") {
    lines.push(
      stale
        ? `WARNING: ${subject} is unconfirmed. Stale evidence last reported ${endsOn ? `an end date of ${endsOn}` : "end of life"}.`
        : `WARNING: ${subject} ended${endsOn ? ` ${endsOn}` : ""}. Upstream security fixes may no longer arrive.`,
    );
  } else if (!verbose && !overview) {
    return "";
  } else if (status === "SUPPORTED" && !stale) {
    lines.push(endsOn ? `${subject} ends ${endsOn}.` : `${subject} is active.`);
  } else {
    lines.push(
      `${subject} is unconfirmed.${stale && endsOn ? ` Last reported end date: ${endsOn} (stale).` : ""}`,
    );
  }
  return [...lines, ...supportEvidence(support, verbose)]
    .flatMap((line) => wrapLifecycleText(line, width))
    .join("\n");
}

function shortSource(source: string): string {
  return URL.canParse(source) ? new URL(source).hostname || source : source;
}

function supportEvidence(support: UpstreamSupport, verbose: boolean): string[] {
  const { securityEvidence, statusEvidence = [], stale } = support;
  const lines: string[] = [];
  if (verbose) {
    if (support.scope) lines.push(`Scope: ${support.scope}`);
    for (const claim of [...securityEvidence, ...statusEvidence]) {
      lines.push(`Source: ${claim.source}`);
      lines.push(
        [
          claim.authority,
          claim.method,
          "status" in claim
            ? claim.status
            : "endsOn" in claim && claim.endsOn && `end ${claim.endsOn}`,
          `observed ${claim.observedAt}`,
        ]
          .filter(Boolean)
          .join(" | "),
      );
    }
    for (const gap of support.gaps ?? [])
      lines.push(`Support gap: ${gap.source} (${gap.reason})`);
  } else {
    const sources = [...securityEvidence, ...statusEvidence].map(
      ({ source, observedAt }) => {
        const label = shortSource(source);
        return stale
          ? `${label} (stale, observed ${toIsoDate(observedAt) ?? observedAt})`
          : label;
      },
    );
    if (sources.length)
      lines.push(`Source: ${[...new Set(sources)].join(", ")}`);
  }
  return lines;
}

/** Keep the two schedules attributable even when only one release is mapped. */
export function formatUpgradeSupport(
  current: UpstreamSupport | null | undefined,
  target: UpstreamSupport | null | undefined,
  width: number,
  verbose: boolean,
): string[] {
  const sides = [current, target];
  const missingSchedules = sides.map((s) =>
    s?.status === "UNKNOWN"
      ? s.gaps?.filter((g) => g.reason === "SCHEDULE_UNAVAILABLE")
      : undefined,
  );

  if (
    !sides.some(
      (s, i) =>
        s &&
        (verbose ||
          missingSchedules[i]?.length ||
          s.status === "CONFLICTING" ||
          s.status === "END_OF_LIFE"),
    )
  )
    return [];
  const evidence = sides.map((s, i) => {
    if (!s) return [];
    const missing = missingSchedules[i];
    if (!verbose && missing?.length) {
      return [
        `Source: ${[...new Set(missing.map((g) => shortSource(g.source)))].join(", ")}`,
      ];
    }
    return supportEvidence(s, verbose);
  });
  const shared =
    !verbose && evidence[0]?.length && evidence[0][0] === evidence[1]?.[0];
  const lines: string[] = [];
  const ended: string[] = [];
  for (const [index, s] of sides.entries()) {
    const label = index === 0 ? "Current" : "Target";
    let fact = "unconfirmed";
    if (s) {
      if (missingSchedules[index]?.length) fact = "schedule unavailable";
      else if (s.status === "CONFLICTING") fact = "disputed (sources disagree)";
      else if (s.stale && s.endsOn)
        fact = `unconfirmed (stale end date ${s.endsOn})`;
      else if (s.stale && s.status === "END_OF_LIFE")
        fact = "unconfirmed (stale end-of-life report)";
      else if (!s.stale && s.status === "END_OF_LIFE") {
        fact = s.endsOn ? `ended ${s.endsOn}` : "ended";
        ended.push(label.toLowerCase());
      } else if (!s.stale && s.status === "SUPPORTED")
        fact = s.endsOn ? `supported until ${s.endsOn}` : "supported";
      fact = `${s.product} ${s.line} ${fact}`;
    }
    lines.push(`${label}: ${fact}`);
    if (!shared) lines.push(...(evidence[index] ?? []));
  }
  if (shared) lines.push(...(evidence[0] ?? []));
  if (ended.length)
    lines.push(
      `WARNING: Upstream security fixes may no longer arrive for ${ended.length === 2 ? "either release" : `the ${ended[0]} release`}.`,
    );
  return lines.flatMap((line) => wrapTerminalProse(line, width, "  "));
}

/** Render once per inspected release, independently of advisory coverage. */
export function formatVulnerabilityLifecycle(
  raw: ReportLifecycle | undefined,
  compact: LeanPackageLifecycle | undefined,
  version: string | undefined,
  width: number,
  verbose: boolean,
  surface: LifecycleTextSurface,
): string {
  return [
    formatSecuritySupport(raw?.upstreamSupport, width, verbose),
    verbose
      ? formatLifecycle(raw, width, version)
      : formatCompactLifecycle(compact, width, surface),
  ]
    .filter(Boolean)
    .join("\n\n");
}

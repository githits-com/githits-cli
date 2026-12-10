import type {
  DiscoveryIndexingEstimate,
  DocCoverage,
  ReadTarget,
  UnifiedSearchCompleted,
  UnifiedSearchDocumentationPreview,
  UnifiedSearchEvidenceRange,
  UnifiedSearchHit,
  UnifiedSearchIndexedRange,
  UnifiedSearchOutcome,
  UnifiedSearchParams,
  UnifiedSearchProgress,
  UnifiedSearchRepositoryEvidence,
  UnifiedSearchSourceStatus,
  UnifiedSearchSymbolContext,
} from "@githits/core-internal";
import { MalformedCodeNavigationResponseError } from "@githits/core-internal";
import { parsePkgseerRegistryArg } from "@githits/core-internal/browser";
import { DEFAULT_WAIT_TIMEOUT_MS } from "./code-navigation-defaults.js";
import { mapCodeNavigationError } from "./code-navigation-error-map.js";
import { discoveryIndexingWaitMs } from "./discovery-indexing-wait.js";
import { buildSearchHitFollowUpCommand } from "./follow-up-command-text.js";
import { formatRepositoryTargetLabel } from "./repository-target.js";
import { isHealthySearchLifecycleState } from "./search-lifecycle.js";
import {
  buildResolutionFromRetryCandidates,
  buildRetryCandidateLine,
  buildSourceCorrespondenceNotes,
  buildSuggestedRefsLine,
  buildTargetResolutionNotes,
  formatTargetResolutionIdentity,
  type LeanAvailableArtifact,
  type LeanTargetResolution,
  projectTargetResolution,
} from "./target-resolution.js";
import { DEFAULT_UNIFIED_SEARCH_LIMIT } from "./unified-search-request.js";

/**
 * Default values folded out of the JSON envelope when the caller did
 * not set them. Agents asked for what they want; echoing the default
 * back wastes tokens. The defaults must stay aligned with
 * `buildUnifiedSearchParams`.
 */
const DEFAULT_LIMIT = DEFAULT_UNIFIED_SEARCH_LIMIT;
const DEFAULT_OFFSET = 0;

/** Whether the client knows that polling the current search reference is safe. */
export function isActiveUnifiedSearchSessionStatus(
  status: string | undefined,
): boolean {
  return (
    status === "PENDING" || status === "INDEXING" || status === "SEARCHING"
  );
}

export interface UnifiedSearchQueryEcho {
  raw: string;
  compiled?: string;
  warnings?: string[];
  sources?: string[];
  filters?: {
    kind?: string;
    category?: string;
    pathPrefix?: string;
    fileIntent?: string;
    publicOnly?: boolean;
  };
  allowPartialResults?: boolean;
  limit?: number;
  offset?: number;
  waitTimeoutMs?: number;
}

export interface UnifiedSearchHighlightsPayload {
  title?: Array<readonly [number, number]>;
}

export interface UnifiedSearchHitPayload {
  type: string;
  target: string;
  requestedTarget?: string;
  freshTarget?: string;
  servedTarget?: string;
  freshness?: string;
  title?: string;
  highlights?: UnifiedSearchHighlightsPayload;
  repositoryEvidence?: Omit<
    UnifiedSearchRepositoryEvidence,
    "focusedSource"
  > | null;
  documentationPreview?: UnifiedSearchDocumentationPreview | null;
  followUp?: string;
  locator: {
    registry?: string;
    packageName?: string;
    version?: string;
    pageId?: string;
    docsReadTarget?: string;
    sourceKind?: string;
    sourceUrl?: string;
    repoUrl?: string;
    gitRef?: string;
    commitSha?: string;
    requestedRef?: string;
    filePath?: string;
    repositoryFilePath?: string;
    startLine?: number;
    endLine?: number;
    evidenceRange?: UnifiedSearchEvidenceRange;
    indexedRange?: UnifiedSearchIndexedRange;
    symbolContext?: UnifiedSearchSymbolContext;
    qualifiedPath?: string;
    kind?: string;
    category?: string;
    language?: string;
  };
}

export interface UnifiedSearchProgressPayload {
  indexingEstimates?: DiscoveryIndexingEstimate[];
  status: string;
  targetsReady: number;
  targetsTotal: number;
  elapsedMs: number;
  query?: string;
  requestedSources?: string[];
  targetMode?: string;
  requestedTargets?: Array<{
    registry?: string;
    name?: string;
    version?: string;
    repoUrl?: string;
    gitRef?: string;
    site?: string;
  }>;
  filters?: UnifiedSearchQueryEcho["filters"];
  limit?: number;
  offset?: number;
  targets?: Array<{
    requested?: string;
    resolvedRequested?: string;
    served?: string;
    freshness?: string;
    indexingRef?: string;
    requestedRefKind?: string;
    targetResolution?: LeanTargetResolution;
    availableVersions?: LeanAvailableArtifact[];
    availableRefs?: LeanAvailableArtifact[];
    suggestedRefs?: LeanAvailableArtifact[];
    coverage?: LeanDocCoverage;
  }>;
  expiresAt?: string;
  next?: string;
}

export interface UnifiedSearchSourceStatusPayload {
  source: string;
  targetLabel: string;
  requestedTarget?: string;
  freshTarget?: string;
  servedTarget?: string;
  targetResolution?: LeanTargetResolution;
  indexingStatus?: string;
  codeIndexState?: string;
  resultCount?: number;
  ignoredFilters?: string[];
  incompatibleFilters?: string[];
  ignoredQueryFeatures?: string[];
  incompatibleQueryFeatures?: string[];
  suggestedSiteTargets?: string[];
  suggestedSiteTargetsTruncated?: boolean;
  note?: string;
  coverage?: LeanDocCoverage;
  contributors?: UnifiedSearchDocumentationContributorPayload[];
}

export interface UnifiedSearchDocumentationContributorCoveragePayload {
  coverageState: string;
  coverageReason?: string;
  pagesCrawled?: number;
  frontierRemaining?: number | null;
  artifactOverflowPageCount?: number;
  estimatedTotalPages?: number;
  note?: string;
}

export interface UnifiedSearchDocumentationContributorPayload {
  kind: "REPOSITORY_DOCS" | "DOCPACK";
  state: "SEARCHED" | "READY" | "PENDING" | "UNAVAILABLE";
  freshness?: "CURRENT" | "PROVISIONAL" | "STALE";
  resultCount: number;
  repositoryUrl?: string;
  commitSha?: string;
  siteKey?: string;
  siteUrl?: string;
  coverage?: UnifiedSearchDocumentationContributorCoveragePayload;
}

/**
 * Lean projection of documentation crawl coverage. Only the fields that
 * change a caller's decision are carried: the state, why it stopped, and
 * enough page counts to judge magnitude.
 */
export interface LeanDocCoverage {
  coverageState: string;
  coverageReason?: string;
  pagesCrawled?: number;
  frontierRemaining?: number;
  estimatedTotalPages?: number;
  note?: string;
}

export interface UnifiedSearchCompletedPayload {
  query: UnifiedSearchQueryEcho;
  completed: true;
  partialResults: boolean;
  hasMore: boolean;
  nextOffset?: number;
  results: UnifiedSearchHitPayload[];
  searchRef?: string;
  /**
   * Top-level execution warnings derived from `sourceStatus`. Promoted
   * here so agents see them without inspecting the nested
   * `sourceStatus` block — the structured detail still lives there for
   * callers that need it. Parser-level warnings stay in
   * {@link UnifiedSearchQueryEcho.warnings}.
   */
  warnings?: string[];
  sourceStatus?: UnifiedSearchSourceStatusPayload[];
  evidenceNotice?: string;
}

export interface UnifiedSearchIncompletePayload {
  query: UnifiedSearchQueryEcho;
  completed: false;
  /** Present only when the response includes a result snapshot. */
  partialResults?: boolean;
  hasMore: boolean;
  nextOffset?: number;
  results: UnifiedSearchHitPayload[];
  searchRef: string;
  progress?: UnifiedSearchProgressPayload;
  warnings?: string[];
  sourceStatus?: UnifiedSearchSourceStatusPayload[];
  evidenceNotice?: string;
}

export interface UnifiedSearchErrorPayload {
  error: string;
  code: string;
  retryable?: boolean;
  details?: Record<string, unknown>;
}

export interface UnifiedSearchStatusResultPayload {
  query?: UnifiedSearchQueryEcho;
  partialResults: boolean;
  warnings?: string[];
  sources?: string[];
  hasMore: boolean;
  nextOffset?: number;
  results: UnifiedSearchHitPayload[];
  sourceStatus?: UnifiedSearchSourceStatusPayload[];
  evidenceNotice?: string;
}

export interface UnifiedSearchStatusCompletedPayload {
  completed: true;
  searchRef?: string;
  result: UnifiedSearchStatusResultPayload;
}

export interface UnifiedSearchStatusIncompletePayload {
  completed: false;
  searchRef: string;
  progress?: UnifiedSearchProgressPayload;
  result?: UnifiedSearchStatusResultPayload;
  warnings?: string[];
}

/** Internal text model; descriptors must pass through public JSON projection. */
export interface UnifiedSearchHitPresentation extends UnifiedSearchHitPayload {
  readTarget?: ReadTarget | null;
}

export interface UnifiedSearchCompletedPresentation
  extends Omit<UnifiedSearchCompletedPayload, "results"> {
  results: UnifiedSearchHitPresentation[];
  /** Selected source facts for text; omitted from public JSON. */
  sourceStatusForText?: UnifiedSearchSourceStatusPayload[];
}
export interface UnifiedSearchIncompletePresentation
  extends Omit<UnifiedSearchIncompletePayload, "results"> {
  results: UnifiedSearchHitPresentation[];
  /** Selected source facts for text; omitted from public JSON. */
  sourceStatusForText?: UnifiedSearchSourceStatusPayload[];
}
export interface UnifiedSearchStatusResultPresentation
  extends Omit<UnifiedSearchStatusResultPayload, "results"> {
  results: UnifiedSearchHitPresentation[];
  /** Selected source facts for text; omitted from public JSON. */
  sourceStatusForText?: UnifiedSearchSourceStatusPayload[];
}
export interface UnifiedSearchStatusCompletedPresentation
  extends Omit<UnifiedSearchStatusCompletedPayload, "result"> {
  result: UnifiedSearchStatusResultPresentation;
}
export interface UnifiedSearchStatusIncompletePresentation
  extends Omit<UnifiedSearchStatusIncompletePayload, "result"> {
  result?: UnifiedSearchStatusResultPresentation;
}

/** Allowlist the existing public hit contract, including producer evidence. */
function projectHitPayload(
  hit: UnifiedSearchHitPresentation,
): UnifiedSearchHitPayload {
  return {
    type: hit.type,
    target: hit.target,
    locator: hit.locator,
    ...(hit.requestedTarget !== undefined
      ? { requestedTarget: hit.requestedTarget }
      : {}),
    ...(hit.freshTarget !== undefined ? { freshTarget: hit.freshTarget } : {}),
    ...(hit.servedTarget !== undefined
      ? { servedTarget: hit.servedTarget }
      : {}),
    ...(hit.freshness !== undefined ? { freshness: hit.freshness } : {}),
    ...(hit.title !== undefined ? { title: hit.title } : {}),
    ...(hit.highlights !== undefined ? { highlights: hit.highlights } : {}),
    ...(hit.repositoryEvidence !== undefined
      ? { repositoryEvidence: hit.repositoryEvidence }
      : {}),
    ...(hit.documentationPreview !== undefined
      ? { documentationPreview: hit.documentationPreview }
      : {}),
    ...(hit.followUp !== undefined ? { followUp: hit.followUp } : {}),
  };
}

/** Retain the public envelope and strip private descriptors at the hit boundary. */
export function projectUnifiedSearchSuccessPayload(
  payload:
    | UnifiedSearchCompletedPresentation
    | UnifiedSearchIncompletePresentation,
): UnifiedSearchCompletedPayload | UnifiedSearchIncompletePayload {
  const projected = { ...payload };
  delete projected.sourceStatusForText;
  return {
    ...projected,
    results: payload.results.map(projectHitPayload),
  };
}

function projectStatusResultPayload(
  payload: UnifiedSearchStatusResultPresentation,
): UnifiedSearchStatusResultPayload {
  const projected = { ...payload };
  delete projected.sourceStatusForText;
  return {
    ...projected,
    results: payload.results.map(projectHitPayload),
  };
}

/** Apply the same hit whitelist to completed and retained status snapshots. */
export function projectUnifiedSearchStatusPayload(
  payload:
    | UnifiedSearchStatusCompletedPresentation
    | UnifiedSearchStatusIncompletePresentation,
): UnifiedSearchStatusCompletedPayload | UnifiedSearchStatusIncompletePayload {
  return payload.completed
    ? {
        ...payload,
        result: projectStatusResultPayload(payload.result),
      }
    : {
        ...payload,
        ...(payload.result !== undefined
          ? { result: projectStatusResultPayload(payload.result) }
          : {}),
      };
}

export function buildUnifiedSearchSuccessPayload(
  params: UnifiedSearchParams,
  rawQuery: string,
  compiledQuery: string,
  outcome: UnifiedSearchOutcome,
): UnifiedSearchCompletedPresentation | UnifiedSearchIncompletePresentation {
  const warnings =
    outcome.state === "completed"
      ? outcome.result.queryWarnings
      : (outcome.result?.queryWarnings ??
        outcome.progress?.queryWarnings ??
        []);
  const progress = compactProgress(outcome.progress);
  const query = buildQueryEcho(params, rawQuery, compiledQuery, warnings);

  if (outcome.state === "incomplete") {
    const result = outcome.result;
    const payload: UnifiedSearchIncompletePresentation = {
      query,
      completed: false,
      hasMore: result?.page.hasMore ?? false,
      results: result?.results.map(buildHitPayload) ?? [],
      searchRef: outcome.searchRef,
    };
    if (result) payload.partialResults = result.partialResults;
    if (result?.page.hasMore === true) {
      payload.nextOffset = result.page.offset + result.page.returned;
    }
    if (progress) payload.progress = progress;
    const sourceStatus = compactSourceStatus(result?.sourceStatus, {
      completed: false,
    });
    if (sourceStatus) payload.sourceStatus = sourceStatus;
    const textSourceStatus = compactSourceStatus(result?.sourceStatus, {
      completed: false,
      includeHealthy: true,
    });
    if (textSourceStatus) payload.sourceStatusForText = textSourceStatus;
    if (result?.evidenceNotice) {
      payload.evidenceNotice = result.evidenceNotice;
    }
    const combinedWarnings = combineWarnings(
      warnings,
      sourceStatus,
      payload.results,
      progress,
      false,
    );
    if (combinedWarnings.length > 0) payload.warnings = combinedWarnings;
    return payload;
  }

  const completed: UnifiedSearchCompletedPresentation = {
    query,
    completed: true,
    partialResults: outcome.result.partialResults,
    hasMore: outcome.result.page.hasMore,
    results: outcome.result.results.map(buildHitPayload),
  };
  if (outcome.result.page.hasMore) {
    completed.nextOffset =
      outcome.result.page.offset + outcome.result.page.returned;
  }
  if (outcome.searchRef) completed.searchRef = outcome.searchRef;
  const sourceStatus = compactSourceStatus(outcome.result.sourceStatus, {
    completed: true,
    includeEmptyResultContext: completed.results.length === 0,
  });
  if (sourceStatus) completed.sourceStatus = sourceStatus;
  const textSourceStatus = compactSourceStatus(outcome.result.sourceStatus, {
    completed: true,
    includeEmptyResultContext: completed.results.length === 0,
    includeHealthy: true,
  });
  if (textSourceStatus) completed.sourceStatusForText = textSourceStatus;
  if (outcome.result.evidenceNotice) {
    completed.evidenceNotice = outcome.result.evidenceNotice;
  }
  const combinedWarnings = combineWarnings(
    warnings,
    sourceStatus,
    completed.results,
    undefined,
    true,
  );
  if (combinedWarnings.length > 0) completed.warnings = combinedWarnings;
  return completed;
}

/**
 * Compose the top-level `warnings[]` array from parser warnings
 * (compile-time issues with the query string) and sourceStatus-derived
 * warnings (runtime issues affecting result completeness). Parser
 * warnings come first so query-shape issues remain at the head of the
 * list; the same ordering applies in `buildUnifiedSearchStatusResultPayload`.
 *
 * `query.warnings` on the echoed query stays populated for callers that
 * specifically inspect the parser-warning surface; including parser
 * warnings here too gives text-v1 readers a single, consistent
 * `warnings:` preamble.
 */
function combineWarnings(
  parserWarnings: readonly string[],
  sourceStatus: UnifiedSearchSourceStatusPayload[] | undefined,
  hits: UnifiedSearchHitPayload[] = [],
  progress?: UnifiedSearchProgressPayload,
  completed = false,
): string[] {
  const out: string[] = [];
  if (parserWarnings.length > 0) out.push(...parserWarnings);
  out.push(...buildHitFreshnessWarnings(hits));
  out.push(...buildProgressFreshnessWarnings(progress));
  out.push(...buildSourceStatusWarnings(sourceStatus, { completed }));
  // Hit-level freshness warnings collapse to the same string when N
  // hits share a target+freshness state ("served older snapshot npm:zod@4.4.3
  // while ... indexes" repeated per-hit). Dedupe at the envelope so
  // the agent sees one signal per condition. Set preserves
  // first-occurrence order, keeping parser warnings at the head.
  return Array.from(new Set(out));
}

export function buildUnifiedSearchErrorPayload(
  error: unknown,
): UnifiedSearchErrorPayload {
  const mapped = mapCodeNavigationError(error);
  const payload: UnifiedSearchErrorPayload = {
    error: mapped.message,
    code: mapped.code,
  };
  if (typeof mapped.retryable === "boolean") {
    payload.retryable = mapped.retryable;
  }
  if (mapped.details && Object.keys(mapped.details).length > 0) {
    payload.details = mapped.details as Record<string, unknown>;
  }
  return payload;
}

export function buildUnifiedSearchStatusPayload(
  outcome: UnifiedSearchOutcome,
):
  | UnifiedSearchStatusCompletedPresentation
  | UnifiedSearchStatusIncompletePresentation {
  if (outcome.state === "incomplete") {
    const payload: UnifiedSearchStatusIncompletePresentation = {
      completed: false,
      searchRef: outcome.searchRef,
    };
    const progress = compactProgress(outcome.progress);
    if (progress) payload.progress = progress;
    const progressWarnings = buildProgressFreshnessWarnings(progress);
    if (progressWarnings.length > 0) payload.warnings = progressWarnings;
    if (outcome.result) {
      payload.result = buildUnifiedSearchStatusResultPayload(outcome.result, {
        completed: false,
      });
    }
    return payload;
  }

  const payload: UnifiedSearchStatusCompletedPresentation = {
    completed: true,
    result: buildUnifiedSearchStatusResultPayload(outcome.result, {
      completed: true,
    }),
  };
  if (outcome.searchRef) payload.searchRef = outcome.searchRef;
  return payload;
}

function buildUnifiedSearchStatusResultPayload(
  result: UnifiedSearchCompleted["result"],
  options: { completed: boolean },
): UnifiedSearchStatusResultPresentation {
  const payload: UnifiedSearchStatusResultPresentation = {
    query: buildStatusQueryEcho(result),
    partialResults: result.partialResults,
    hasMore: result.page.hasMore,
    results: result.results.map(buildHitPayload),
  };
  if (result.page.hasMore) {
    payload.nextOffset = result.page.offset + result.page.returned;
  }
  if (result.sources.length > 0) {
    payload.sources = result.sources.map((entry) => entry.toLowerCase());
  }
  const sourceStatus = compactSourceStatus(result.sourceStatus, {
    ...options,
    includeEmptyResultContext: options.completed && result.results.length === 0,
  });
  if (sourceStatus) payload.sourceStatus = sourceStatus;
  const textSourceStatus = compactSourceStatus(result.sourceStatus, {
    ...options,
    includeEmptyResultContext: options.completed && result.results.length === 0,
    includeHealthy: true,
  });
  if (textSourceStatus) payload.sourceStatusForText = textSourceStatus;
  if (result.evidenceNotice) payload.evidenceNotice = result.evidenceNotice;
  const combinedWarnings = combineWarnings(
    result.queryWarnings,
    sourceStatus,
    [],
    undefined,
    options.completed,
  );
  if (combinedWarnings.length > 0) {
    payload.warnings = combinedWarnings;
  }
  return payload;
}

function buildStatusQueryEcho(
  result: UnifiedSearchCompleted["result"],
): UnifiedSearchQueryEcho {
  // Status responses only retain the backend result query. Request-only
  // compile/filter metadata is not available when following up by searchRef.
  const query: UnifiedSearchQueryEcho = {
    raw: result.query,
  };
  if (result.queryWarnings.length > 0) {
    query.warnings = result.queryWarnings;
  }
  if (result.sources.length > 0) {
    query.sources = result.sources.map((entry) => entry.toLowerCase());
  }
  return query;
}

function buildQueryEcho(
  params: UnifiedSearchParams,
  rawQuery: string,
  compiledQuery: string,
  warnings: string[],
): UnifiedSearchQueryEcho {
  const echo: UnifiedSearchQueryEcho = {
    raw: rawQuery,
  };
  if (compiledQuery !== rawQuery) {
    echo.compiled = compiledQuery;
  }
  if (warnings.length > 0) {
    echo.warnings = warnings;
  }
  if (params.sources && params.sources.length > 0) {
    echo.sources = params.sources.map((entry) => entry.toLowerCase());
  }
  if (params.filters) {
    const filters: UnifiedSearchQueryEcho["filters"] = {};
    if (params.filters.kind) filters.kind = params.filters.kind.toLowerCase();
    if (params.filters.category)
      filters.category = params.filters.category.toLowerCase();
    if (params.filters.pathPrefix)
      filters.pathPrefix = params.filters.pathPrefix;
    if (params.filters.fileIntent)
      filters.fileIntent = params.filters.fileIntent.toLowerCase();
    if (typeof params.filters.publicOnly === "boolean")
      filters.publicOnly = params.filters.publicOnly;
    if (Object.keys(filters).length > 0) echo.filters = filters;
  }
  if (params.allowPartialResults === false) {
    echo.allowPartialResults = false;
  }
  if (params.limit !== undefined && params.limit !== DEFAULT_LIMIT) {
    echo.limit = params.limit;
  }
  if (params.offset !== undefined && params.offset !== DEFAULT_OFFSET) {
    echo.offset = params.offset;
  }
  if (
    params.waitTimeoutMs !== undefined &&
    params.waitTimeoutMs !== DEFAULT_WAIT_TIMEOUT_MS
  ) {
    echo.waitTimeoutMs = params.waitTimeoutMs;
  }
  return echo;
}

function buildHitPayload(hit: UnifiedSearchHit): UnifiedSearchHitPresentation {
  assertSearchFollowUpInvariant(hit);
  const payload: UnifiedSearchHitPresentation = {
    type: hit.resultType.toLowerCase(),
    target: formatTargetLabel(hit.targetLabel, hit.locator.repoUrl),
    locator: buildLocatorPayload(hit),
  };
  if (hit.readTarget !== undefined) payload.readTarget = hit.readTarget;
  appendFreshness(
    payload,
    {
      requestedTargetLabel: hit.requestedTargetLabel,
      freshTargetLabel: hit.freshTargetLabel,
      servedTargetLabel: hit.servedTargetLabel,
      freshness: hit.freshness,
    },
    hit.locator.repoUrl,
  );
  if (hit.title) payload.title = hit.title;
  const highlights = buildHighlights(hit.highlights);
  if (highlights) payload.highlights = highlights;
  if (hit.repositoryEvidence !== undefined) {
    if (hit.repositoryEvidence === null) {
      payload.repositoryEvidence = null;
    } else {
      const { focusedSource: _legacySource, ...evidence } =
        hit.repositoryEvidence;
      payload.repositoryEvidence = evidence;
    }
  }
  if (hit.documentationPreview !== undefined) {
    payload.documentationPreview = hit.documentationPreview;
  }
  const followUp = buildSearchHitFollowUpCommand(payload);
  if (followUp) payload.followUp = followUp;
  return payload;
}

function formatTargetLabel(label: string, repoUrl?: string): string {
  return formatRepositoryTargetLabel(label, repoUrl) ?? label;
}

function buildLocatorPayload(
  hit: UnifiedSearchHit,
): UnifiedSearchHitPayload["locator"] {
  const locator: UnifiedSearchHitPayload["locator"] = {};
  const src = hit.locator;
  if (src.registry) locator.registry = src.registry;
  if (src.packageName) locator.packageName = src.packageName;
  if (src.version) locator.version = src.version;
  if (src.pageId) locator.pageId = src.pageId;
  if (src.docsReadTarget) locator.docsReadTarget = src.docsReadTarget;
  if (src.sourceKind) locator.sourceKind = src.sourceKind;
  if (src.sourceUrl) locator.sourceUrl = src.sourceUrl;
  if (src.repoUrl) locator.repoUrl = src.repoUrl;
  if (src.gitRef) locator.gitRef = src.gitRef;
  if (src.commitSha) locator.commitSha = src.commitSha;
  if (src.requestedRef) locator.requestedRef = src.requestedRef;
  if (src.filePath) locator.filePath = src.filePath;
  if (src.repositoryFilePath) {
    locator.repositoryFilePath = src.repositoryFilePath;
  }
  if (typeof src.startLine === "number") locator.startLine = src.startLine;
  if (typeof src.endLine === "number") locator.endLine = src.endLine;
  if (src.evidenceRange) locator.evidenceRange = { ...src.evidenceRange };
  if (src.indexedRange) locator.indexedRange = { ...src.indexedRange };
  if (src.symbolContext) {
    if (src.symbolContext.relation === "encloses_match") {
      locator.symbolContext = {
        name: src.symbolContext.name,
        relation: src.symbolContext.relation,
        definitionRange: { ...src.symbolContext.definitionRange },
        ...(src.symbolContext.qualifiedPath
          ? { qualifiedPath: src.symbolContext.qualifiedPath }
          : {}),
        ...(src.symbolContext.kind ? { kind: src.symbolContext.kind } : {}),
      };
    } else {
      locator.symbolContext = {
        name: src.symbolContext.name,
        relation: src.symbolContext.relation,
        ...(src.symbolContext.qualifiedPath
          ? { qualifiedPath: src.symbolContext.qualifiedPath }
          : {}),
        ...(src.symbolContext.kind ? { kind: src.symbolContext.kind } : {}),
        ...(src.symbolContext.definitionRange
          ? { definitionRange: { ...src.symbolContext.definitionRange } }
          : {}),
      };
    }
  }
  // Top-level symbols often have qualifiedPath identical to title;
  // skip the duplicate. Nested members (e.g. `MyClass.method`) still
  // carry the disambiguating path.
  if (src.qualifiedPath && src.qualifiedPath !== hit.title) {
    locator.qualifiedPath = src.qualifiedPath;
  }
  if (src.kind) locator.kind = src.kind;
  if (src.category) locator.category = src.category;
  if (src.language) locator.language = src.language;
  return locator;
}

function buildHighlights(
  highlights: UnifiedSearchHit["highlights"],
): UnifiedSearchHighlightsPayload | undefined {
  if (!highlights) return undefined;
  const compact: UnifiedSearchHighlightsPayload = {};
  if (highlights.title && highlights.title.length > 0) {
    compact.title = highlights.title;
  }
  return Object.keys(compact).length > 0 ? compact : undefined;
}

function compactProgress(
  progress: UnifiedSearchProgress | undefined,
): UnifiedSearchProgressPayload | undefined {
  if (!progress) return undefined;
  const payload: UnifiedSearchProgressPayload = {
    status: progress.status,
    targetsReady: progress.targetsReady,
    targetsTotal: progress.targetsTotal,
    elapsedMs: progress.elapsedMs,
  };
  if (progress.query) payload.query = progress.query;
  if (progress.requestedSources?.length) {
    payload.requestedSources = progress.requestedSources.map((entry) =>
      entry.toLowerCase(),
    );
  }
  if (progress.targetMode) payload.targetMode = progress.targetMode;
  if (progress.requestedTargets?.length) {
    payload.requestedTargets = progress.requestedTargets;
  }
  if (progress.filters) payload.filters = buildFilterEcho(progress.filters);
  if (typeof progress.limit === "number") payload.limit = progress.limit;
  if (typeof progress.offset === "number") payload.offset = progress.offset;
  const targets = progress.targets?.map(compactProgressTarget).filter(Boolean);
  if (targets?.length) {
    payload.targets = targets as NonNullable<
      UnifiedSearchProgressPayload["targets"]
    >;
  }
  if (progress.indexingEstimates !== undefined) {
    payload.indexingEstimates = progress.indexingEstimates.map(
      compactIndexingEstimate,
    );
  }
  if (progress.expiresAt) payload.expiresAt = progress.expiresAt;
  payload.next = isActiveUnifiedSearchSessionStatus(progress.status)
    ? `search_status search_ref=${JSON.stringify(progress.searchRef)} wait_timeout_ms=${discoveryIndexingWaitMs(progress.indexingEstimates)}`
    : "rerun search";
  return payload;
}

function compactIndexingEstimate(
  estimate: DiscoveryIndexingEstimate,
): DiscoveryIndexingEstimate {
  return {
    ...estimate,
    targets:
      estimate.kind === "REPOSITORY"
        ? estimate.targets.map(
            (target) =>
              formatRepositoryTargetLabel(target, estimate.repositoryUrl) ??
              target,
          )
        : [...estimate.targets],
  };
}

function appendFreshness(
  payload: {
    requestedTarget?: string;
    freshTarget?: string;
    servedTarget?: string;
    freshness?: string;
  },
  source: {
    requestedTargetLabel?: string;
    freshTargetLabel?: string;
    servedTargetLabel?: string;
    freshness?: string;
  },
  repoUrl?: string,
): void {
  if (
    !isTrustRelevantFreshness(source.freshness) ||
    !labelsDiverge({
      requestedTarget: source.requestedTargetLabel,
      freshTarget: source.freshTargetLabel,
      servedTarget: source.servedTargetLabel,
    })
  ) {
    return;
  }
  if (source.requestedTargetLabel)
    payload.requestedTarget = formatTargetLabel(
      source.requestedTargetLabel,
      repoUrl,
    );
  if (source.freshTargetLabel)
    payload.freshTarget = formatTargetLabel(source.freshTargetLabel, repoUrl);
  if (source.servedTargetLabel)
    payload.servedTarget = formatTargetLabel(source.servedTargetLabel, repoUrl);
  if (source.freshness) payload.freshness = source.freshness;
}

function compactProgressTarget(
  target: NonNullable<UnifiedSearchProgress["targets"]>[number],
): NonNullable<UnifiedSearchProgressPayload["targets"]>[number] | undefined {
  const payload: NonNullable<UnifiedSearchProgressPayload["targets"]>[number] =
    {};
  if (target.requested)
    payload.requested = formatTargetLabel(
      target.requested,
      target.targetResolution?.requested?.repoUrl,
    );
  if (target.resolvedRequested)
    payload.resolvedRequested = formatTargetLabel(
      target.resolvedRequested,
      target.targetResolution?.resolvedRequested?.repoUrl,
    );
  if (target.served)
    payload.served = formatTargetLabel(
      target.served,
      target.targetResolution?.served?.repoUrl,
    );
  if (target.freshness) payload.freshness = target.freshness;
  if (target.indexingRef) payload.indexingRef = target.indexingRef;
  if (target.requestedRefKind)
    payload.requestedRefKind = target.requestedRefKind;
  const targetResolution = projectTargetResolution(target.targetResolution);
  if (targetResolution) payload.targetResolution = targetResolution;
  if (target.availableVersions?.length) {
    payload.availableVersions = target.availableVersions;
  }
  if (target.availableRefs?.length) {
    payload.availableRefs = target.availableRefs;
  }
  if (target.suggestedRefs?.length) {
    payload.suggestedRefs = target.suggestedRefs;
  }
  const coverage = projectDocCoverage(target.coverage);
  if (coverage) payload.coverage = coverage;
  return Object.keys(payload).length > 0 ? payload : undefined;
}

function buildFilterEcho(
  filters: NonNullable<UnifiedSearchProgress["filters"]>,
): UnifiedSearchQueryEcho["filters"] | undefined {
  const echo: NonNullable<UnifiedSearchQueryEcho["filters"]> = {};
  if (filters.kind) echo.kind = filters.kind.toLowerCase();
  if (filters.category) echo.category = filters.category.toLowerCase();
  if (filters.pathPrefix) echo.pathPrefix = filters.pathPrefix;
  if (filters.fileIntent) echo.fileIntent = filters.fileIntent.toLowerCase();
  if (typeof filters.publicOnly === "boolean") {
    echo.publicOnly = filters.publicOnly;
  }
  return Object.keys(echo).length > 0 ? echo : undefined;
}

/**
 * Promote noteworthy `sourceStatus` entries into top-level human-readable
 * warning strings so callers see them without inspecting the nested
 * structured block. Mitigation for backend issue B5 (search responses
 * with internal `sources: ["DOCS"]` plus a `kind:`/`lang:` qualifier silently
 * return empty results because the only signal — incompatibility — is
 * buried inside `sourceStatus[].note`).
 *
 * Order: each compacted entry contributes at most one warning. We
 * derive the message from the structured fields first; if none of
 * those fired but a free-form `note` is present, the note alone is
 * promoted. Iteration order matches `compactSourceStatus`, which is
 * the backend's order.
 */
export function buildSourceStatusWarnings(
  sourceStatus: UnifiedSearchSourceStatusPayload[] | undefined,
  options: { completed?: boolean } = {},
): string[] {
  if (!sourceStatus || sourceStatus.length === 0) return [];
  const warnings: string[] = [];
  for (const entry of sourceStatus) {
    const message = warningForEntry(entry, options);
    if (message !== undefined) warnings.push(message);
  }
  return warnings;
}

function buildHitFreshnessWarnings(hits: UnifiedSearchHitPayload[]): string[] {
  return hits
    .map((hit) =>
      freshnessWarning({
        freshness: hit.freshness,
        requestedTarget: hit.requestedTarget,
        freshTarget: hit.freshTarget,
        servedTarget: hit.servedTarget,
      }),
    )
    .filter((entry): entry is string => Boolean(entry));
}

function buildProgressFreshnessWarnings(
  progress: UnifiedSearchProgressPayload | undefined,
): string[] {
  return (progress?.targets ?? [])
    .map((target) =>
      freshnessWarning({
        freshness: target.freshness,
        requestedTarget: target.requested,
        freshTarget: target.resolvedRequested,
        servedTarget: target.served,
      }),
    )
    .concat(
      (progress?.targets ?? [])
        .map((target) => progressTargetResolutionWarning(target))
        .filter((entry): entry is string => Boolean(entry)),
    )
    .filter((entry): entry is string => Boolean(entry));
}

function progressTargetResolutionWarning(
  target: NonNullable<UnifiedSearchProgressPayload["targets"]>[number],
): string | undefined {
  const notes = buildTargetResolutionNotes(
    target.targetResolution ?? buildResolutionFromRetryCandidates(target),
  );
  const coverage = docCoverageWarningReason(target.coverage);
  if (coverage) notes.push(coverage);
  return notes.length > 0 ? notes.join(" ") : undefined;
}

function freshnessWarning(input: {
  freshness?: string;
  requestedTarget?: string;
  freshTarget?: string;
  servedTarget?: string;
}): string | undefined {
  if (!isTrustRelevantFreshness(input.freshness)) return undefined;
  if (!labelsDiverge(input)) return undefined;
  const requested = input.requestedTarget ?? "requested target";
  const served = input.servedTarget ?? "served target";
  const fresh = input.freshTarget;
  return fresh
    ? `requested ${requested}; served older snapshot ${served} while ${fresh} indexes.`
    : `requested ${requested}; served older snapshot ${served}.`;
}

function isTrustRelevantFreshness(value: string | undefined): boolean {
  return value === "STALE" || isPreparingSourceState(value);
}

function labelsDiverge(input: {
  requestedTarget?: string;
  freshTarget?: string;
  servedTarget?: string;
}): boolean {
  const served = input.servedTarget;
  if (!served) return false;
  return Boolean(
    input.freshTarget &&
      canonicalTargetLabel(input.freshTarget) !== canonicalTargetLabel(served),
  );
}

function canonicalTargetLabel(label: string): string {
  const parsed = parsePackageVersionLabel(label);
  if (!parsed) return formatTargetLabel(label);
  const version = parsed.version.replace(/^v(?=\d)/i, "");
  return `${parsed.registry.toLowerCase()}:${parsed.packageName}@${version}`;
}

function parsePackageVersionLabel(
  label: string,
): { registry: string; packageName: string; version: string } | undefined {
  const registryEnd = label.indexOf(":");
  if (registryEnd <= 0) return undefined;
  const registry = label.slice(0, registryEnd);
  if (!parsePkgseerRegistryArg(registry)) return undefined;
  const versionStart = label.lastIndexOf("@");
  if (versionStart <= registryEnd + 1) return undefined;
  const version = label.slice(versionStart + 1);
  if (!version) return undefined;
  return {
    registry,
    packageName: label.slice(registryEnd + 1, versionStart),
    version,
  };
}

/**
 * Build the human-readable reason for incomplete documentation coverage.
 *
 * Backend notes remain preferred except for PARTIAL, whose currently deployed
 * note derives indexing progress from the coverage state. PARTIAL therefore
 * uses neutral client wording until that backend copy is corrected. Coverage
 * describes a selected published corpus; it does not imply indexing progress
 * or retryability.
 */
function docCoverageWarningReason(
  coverage: LeanDocCoverage | undefined,
): string | undefined {
  if (!coverage) return undefined;
  const scale = docCoverageScale(coverage);
  if (coverage.note && coverage.coverageState !== "PARTIAL") {
    return `${coverage.note}${scale}`;
  }
  if (coverage.coverageState === "PARTIAL") {
    return `published docs coverage is partial; evidence may be incomplete${scale}`;
  }
  if (coverage.coverageState === "CAPPED") {
    const reason = coverage.coverageReason
      ? ` (${coverage.coverageReason})`
      : "";
    return `published docs coverage is capped${reason}; evidence may be incomplete${scale}`;
  }
  return undefined;
}

/** Render page counts when known, so callers can judge how much is missing. */
function docCoverageScale(coverage: LeanDocCoverage): string {
  const parts: string[] = [];
  if (typeof coverage.pagesCrawled === "number") {
    parts.push(`${coverage.pagesCrawled} published pages`);
  }
  if (typeof coverage.frontierRemaining === "number") {
    parts.push(
      `${coverage.frontierRemaining} discovered pages outside this snapshot`,
    );
  } else if (typeof coverage.estimatedTotalPages === "number") {
    parts.push(`~${coverage.estimatedTotalPages} pages estimated`);
  }
  return parts.length > 0 ? ` [${parts.join(", ")}]` : "";
}

function warningForEntry(
  entry: UnifiedSearchSourceStatusPayload,
  options: { completed?: boolean },
): string | undefined {
  const reasons: string[] = [];
  const freshness = freshnessWarning({
    freshness: entry.codeIndexState,
    requestedTarget: entry.requestedTarget,
    freshTarget: entry.freshTarget,
    servedTarget: entry.servedTarget,
  });
  const correspondence = buildSourceCorrespondenceNotes(entry.targetResolution);
  if (freshness) return [freshness, ...correspondence].join(" ");
  const terminalLifecycleReason = terminalLifecycleWarningReason(entry);
  if (terminalLifecycleReason) {
    reasons.push(terminalLifecycleReason, ...correspondence);
  } else {
    const targetResolutionWarning = targetResolutionWarningForEntry(
      entry,
      options,
    );
    if (targetResolutionWarning) reasons.push(targetResolutionWarning);
  }
  const coverageReason = docCoverageWarningReason(entry.coverage);
  if (coverageReason) reasons.push(coverageReason);
  if (entry.incompatibleQueryFeatures?.length) {
    reasons.push(
      `incompatible query features [${entry.incompatibleQueryFeatures.join(", ")}]`,
    );
  }
  if (entry.ignoredQueryFeatures?.length) {
    reasons.push(
      `ignored query features [${entry.ignoredQueryFeatures.join(", ")}]`,
    );
  }
  if (entry.incompatibleFilters?.length) {
    reasons.push(
      `incompatible filters [${entry.incompatibleFilters.join(", ")}]`,
    );
  }
  if (entry.ignoredFilters?.length) {
    reasons.push(`ignored filters [${entry.ignoredFilters.join(", ")}]`);
  }
  // Empty completed results intentionally retain lifecycle context. STALE is
  // usable and warns only when target divergence produced a freshness warning.
  if (
    !terminalLifecycleReason &&
    reasons.length === 0 &&
    entry.indexingStatus &&
    !isHealthySearchLifecycleState(entry.indexingStatus) &&
    entry.indexingStatus !== "STALE" &&
    !(isPreparingSourceState(entry.indexingStatus) && options.completed)
  ) {
    reasons.push(`indexing status ${entry.indexingStatus}`);
  }
  if (
    !terminalLifecycleReason &&
    reasons.length === 0 &&
    entry.codeIndexState
  ) {
    if (
      !isHealthySearchLifecycleState(entry.codeIndexState) &&
      entry.codeIndexState !== "STALE" &&
      !(isPreparingSourceState(entry.codeIndexState) && options.completed)
    ) {
      reasons.push(
        entry.codeIndexState === "PROVISIONAL"
          ? "code index state provisional (still indexing)"
          : `code index state ${entry.codeIndexState}`,
      );
    }
  }
  // Source/target prefix anchors the message so an agent reading
  // multi-source warnings can tell which target each refers to.
  const prefix = `Source '${entry.source}' for ${formatSourceStatusTarget(entry)}`;
  if (reasons.length > 0) {
    return `${prefix}: ${reasons.join("; ")}`;
  }
  if (entry.note) {
    return `${prefix}: ${entry.note}`;
  }
  return undefined;
}

function formatSourceStatusTarget(
  entry: UnifiedSearchSourceStatusPayload,
): string {
  return (
    formatTargetResolutionIdentity(entry.targetResolution?.requested) ??
    formatRepositoryTargetLabel(entry.targetLabel) ??
    entry.targetLabel
  );
}

/** Queued and running source work is progress, not a terminal failure. */
function isPreparingSourceState(state: string | undefined): boolean {
  return state === "PENDING" || state === "INDEXING";
}

function terminalLifecycleWarningReason(
  entry: UnifiedSearchSourceStatusPayload,
): string | undefined {
  const states = Array.from(
    new Set([entry.indexingStatus, entry.codeIndexState].filter(Boolean)),
  ) as string[];
  const terminalStates = states.filter(
    (state) =>
      !isHealthySearchLifecycleState(state) &&
      !isPreparingSourceState(state) &&
      state !== "STALE" &&
      state !== "PROVISIONAL",
  );
  if (terminalStates.length === 0) return undefined;
  const status = terminalStates.join("/");
  return entry.note ? `${entry.note} (${status})` : `status ${status}`;
}

function targetResolutionWarningForEntry(
  entry: UnifiedSearchSourceStatusPayload,
  options: { completed?: boolean },
): string | undefined {
  const notes =
    entry.targetResolution?.freshness === "indexing" && options.completed
      ? buildSourceCorrespondenceNotes(entry.targetResolution)
      : buildTargetResolutionNotes(entry.targetResolution);
  return notes.length > 0 ? notes.join(" ") : undefined;
}

/**
 * Project crawl coverage into the lean payload shape, keeping only states
 * that mean served evidence may be incomplete. `COMPLETE` is dropped so
 * healthy site searches stay free of noise.
 */
function projectDocCoverage(
  coverage: DocCoverage | undefined,
): LeanDocCoverage | undefined {
  if (!coverage) return undefined;
  if (
    coverage.coverageState !== "PARTIAL" &&
    coverage.coverageState !== "CAPPED"
  ) {
    return undefined;
  }
  const out: LeanDocCoverage = { coverageState: coverage.coverageState };
  if (coverage.coverageReason) out.coverageReason = coverage.coverageReason;
  if (typeof coverage.pagesCrawled === "number") {
    out.pagesCrawled = coverage.pagesCrawled;
  }
  if (typeof coverage.frontierRemaining === "number") {
    out.frontierRemaining = coverage.frontierRemaining;
  }
  if (typeof coverage.estimatedTotalPages === "number") {
    out.estimatedTotalPages = coverage.estimatedTotalPages;
  }
  if (coverage.note) out.note = coverage.note;
  return out;
}

function compactSourceStatus(
  sourceStatus: UnifiedSearchSourceStatus[] | undefined,
  options: {
    completed?: boolean;
    includeEmptyResultContext?: boolean;
    includeHealthy?: boolean;
  } = {},
): UnifiedSearchSourceStatusPayload[] | undefined {
  if (!sourceStatus || sourceStatus.length === 0) return undefined;
  const compact: UnifiedSearchSourceStatusPayload[] = [];
  for (const entry of sourceStatus) {
    const slim = compactSourceStatusEntry(entry, options);
    if (slim) compact.push(slim);
  }
  return compact.length > 0 ? compact : undefined;
}

function compactSourceStatusEntry(
  entry: UnifiedSearchSourceStatus,
  options: {
    completed?: boolean;
    includeEmptyResultContext?: boolean;
    includeHealthy?: boolean;
  },
): UnifiedSearchSourceStatusPayload | undefined {
  const payload: UnifiedSearchSourceStatusPayload = {
    source: entry.source.toLowerCase(),
    targetLabel: formatTargetLabel(
      entry.targetLabel,
      entry.targetResolution?.requested?.repoUrl,
    ),
  };
  let interesting = false;
  const contributors = projectDocumentationContributors(entry.contributors);
  if (contributors) {
    payload.contributors = contributors;
    interesting = true;
  }

  if (options.includeEmptyResultContext) {
    const servedTarget = entry.servedTargetLabel
      ? formatTargetLabel(
          entry.servedTargetLabel,
          entry.targetResolution?.served?.repoUrl ??
            entry.targetResolution?.requested?.repoUrl,
        )
      : undefined;
    const comparisonTarget = servedTarget ?? payload.targetLabel;
    const requestedTarget = entry.requestedTargetLabel
      ? formatTargetLabel(
          entry.requestedTargetLabel,
          entry.targetResolution?.requested?.repoUrl,
        )
      : undefined;
    const freshTarget = entry.freshTargetLabel
      ? formatTargetLabel(
          entry.freshTargetLabel,
          entry.targetResolution?.resolvedRequested?.repoUrl ??
            entry.targetResolution?.requested?.repoUrl,
        )
      : undefined;
    if (
      requestedTarget &&
      canonicalTargetLabel(requestedTarget) !==
        canonicalTargetLabel(comparisonTarget)
    ) {
      payload.requestedTarget = requestedTarget;
    }
    if (
      freshTarget &&
      canonicalTargetLabel(freshTarget) !==
        canonicalTargetLabel(comparisonTarget)
    ) {
      payload.freshTarget = freshTarget;
    }
    const contributorIdentityDiverges = Boolean(
      contributors &&
        servedTarget &&
        (canonicalTargetLabel(servedTarget) !==
          canonicalTargetLabel(payload.targetLabel) ||
          payload.requestedTarget ||
          payload.freshTarget),
    );
    if (servedTarget && (!contributors || contributorIdentityDiverges)) {
      payload.servedTarget = servedTarget;
    }
    if (!contributors) {
      if (entry.indexingStatus) payload.indexingStatus = entry.indexingStatus;
      if (entry.codeIndexState) payload.codeIndexState = entry.codeIndexState;
      if (typeof entry.resultCount === "number") {
        payload.resultCount = entry.resultCount;
      }
    }
    interesting = true;
  }

  const staleDiverges =
    entry.codeIndexState === "STALE" &&
    labelsDiverge({
      requestedTarget: entry.requestedTargetLabel,
      freshTarget: entry.freshTargetLabel,
      servedTarget: entry.servedTargetLabel,
    });
  if (staleDiverges) {
    if (entry.requestedTargetLabel)
      payload.requestedTarget = formatTargetLabel(
        entry.requestedTargetLabel,
        entry.targetResolution?.requested?.repoUrl,
      );
    if (entry.freshTargetLabel)
      payload.freshTarget = formatTargetLabel(
        entry.freshTargetLabel,
        entry.targetResolution?.resolvedRequested?.repoUrl ??
          entry.targetResolution?.requested?.repoUrl,
      );
    if (entry.servedTargetLabel)
      payload.servedTarget = formatTargetLabel(
        entry.servedTargetLabel,
        entry.targetResolution?.served?.repoUrl ??
          entry.targetResolution?.requested?.repoUrl,
      );
    payload.codeIndexState = entry.codeIndexState;
    interesting = true;
  }

  const targetResolution = projectTargetResolution(entry.targetResolution);
  if (targetResolution) {
    const targetResolutionCarriesNotes =
      buildTargetResolutionNotes(targetResolution).length > 0;
    const hasRetryCandidates = Boolean(
      buildRetryCandidateLine(targetResolution) ??
        buildSuggestedRefsLine(targetResolution),
    );
    const hasCorrespondence = [
      targetResolution.requested,
      targetResolution.resolvedRequested,
      targetResolution.served,
    ].some((identity) => identity?.releaseCorrespondence != null);
    const targetResolutionIsInteresting =
      hasCorrespondence ||
      (targetResolutionCarriesNotes &&
        !(targetResolution.freshness === "indexing" && options.completed)) ||
      (targetResolution.freshness === "current" && hasRetryCandidates);
    if (
      options.includeHealthy ||
      !contributors ||
      targetResolutionCarriesNotes ||
      targetResolutionIsInteresting
    ) {
      payload.targetResolution = targetResolution;
    }
    if (targetResolutionIsInteresting) {
      interesting = true;
    }
  }

  // Suppress healthy lifecycle states. INDEXED means searchable; CURRENT
  // and STALE both have data agents can use (STALE = served from a slightly
  // older navpack while a reindex runs — we do not warn agents about it).
  if (
    entry.indexingStatus &&
    entry.indexingStatus !== "INDEXED" &&
    !(isPreparingSourceState(entry.indexingStatus) && options.completed)
  ) {
    payload.indexingStatus = entry.indexingStatus;
    interesting = true;
  }
  if (
    entry.codeIndexState &&
    entry.codeIndexState !== "CURRENT" &&
    (entry.codeIndexState !== "STALE" || staleDiverges) &&
    !(isPreparingSourceState(entry.codeIndexState) && options.completed)
  ) {
    payload.codeIndexState = entry.codeIndexState;
    interesting = true;
  }
  // Documentation crawl coverage. Deliberately NOT suppressed when
  // `options.completed` is true: a completed search over a partially
  // crawled site is exactly the case where evidence may be missing while
  // the response looks authoritative, so the caller must still be told.
  // `COMPLETE` carries no actionable signal and stays silent; `NONE` is
  // already dropped upstream.
  if (!contributors) {
    const coverage = projectDocCoverage(entry.coverage);
    if (coverage) {
      payload.coverage = coverage;
      interesting = true;
    }
  }
  if (
    !contributors &&
    !options.includeEmptyResultContext &&
    typeof entry.resultCount === "number" &&
    (entry.resultCount > 0 || options.includeHealthy)
  ) {
    payload.resultCount = entry.resultCount;
  }
  if (entry.ignoredFilters.length > 0) {
    payload.ignoredFilters = entry.ignoredFilters;
    interesting = true;
  }
  if (entry.incompatibleFilters.length > 0) {
    payload.incompatibleFilters = entry.incompatibleFilters;
    interesting = true;
  }
  if (entry.ignoredQueryFeatures.length > 0) {
    payload.ignoredQueryFeatures = entry.ignoredQueryFeatures;
    interesting = true;
  }
  if (entry.incompatibleQueryFeatures.length > 0) {
    payload.incompatibleQueryFeatures = entry.incompatibleQueryFeatures;
    interesting = true;
  }
  if (
    entry.suggestedSiteTargets.length > 0 ||
    entry.suggestedSiteTargetsTruncated
  ) {
    payload.suggestedSiteTargets = entry.suggestedSiteTargets;
    payload.suggestedSiteTargetsTruncated = entry.suggestedSiteTargetsTruncated;
    interesting = true;
  }
  // Contributors already disclose this exact backend progress state. Keep the
  // suppression narrow so unrelated pair-level notes remain actionable.
  const redundantContributorNote =
    contributors &&
    entry.source === "DOCS" &&
    entry.note === "Documentation indexing in progress";
  if (entry.note && !redundantContributorNote) {
    payload.note = entry.note;
    interesting = true;
  }

  return interesting || options.includeHealthy ? payload : undefined;
}

function projectDocumentationContributors(
  contributors: UnifiedSearchSourceStatus["contributors"],
): UnifiedSearchDocumentationContributorPayload[] | undefined {
  if (!contributors || contributors.length === 0) return undefined;
  return contributors.map((contributor) => {
    const payload: UnifiedSearchDocumentationContributorPayload = {
      kind: contributor.kind,
      state: contributor.state,
      resultCount: contributor.resultCount,
    };
    if (contributor.freshness) payload.freshness = contributor.freshness;
    if (contributor.kind === "REPOSITORY_DOCS") {
      if (contributor.repositoryUrl) {
        payload.repositoryUrl = contributor.repositoryUrl;
      }
      if (contributor.commitSha) payload.commitSha = contributor.commitSha;
    } else {
      if (contributor.siteKey) payload.siteKey = contributor.siteKey;
      if (contributor.siteUrl) payload.siteUrl = contributor.siteUrl;
      const coverage = projectDocumentationContributorCoverage(
        contributor.coverage,
      );
      if (coverage) payload.coverage = coverage;
    }
    return payload;
  });
}

function projectDocumentationContributorCoverage(
  coverage: DocCoverage | undefined,
): UnifiedSearchDocumentationContributorCoveragePayload | undefined {
  if (!coverage) return undefined;
  const payload: UnifiedSearchDocumentationContributorCoveragePayload = {
    coverageState: coverage.coverageState,
  };
  if (coverage.coverageReason) {
    payload.coverageReason = coverage.coverageReason;
  }
  if (typeof coverage.pagesCrawled === "number") {
    payload.pagesCrawled = coverage.pagesCrawled;
  }
  if (
    typeof coverage.frontierRemaining === "number" ||
    coverage.frontierRemaining === null
  ) {
    payload.frontierRemaining = coverage.frontierRemaining;
  }
  if (typeof coverage.artifactOverflowPageCount === "number") {
    payload.artifactOverflowPageCount = coverage.artifactOverflowPageCount;
  }
  if (typeof coverage.estimatedTotalPages === "number") {
    payload.estimatedTotalPages = coverage.estimatedTotalPages;
  }
  if (coverage.note) payload.note = coverage.note;
  return payload;
}

function assertSearchFollowUpInvariant(hit: UnifiedSearchHit): void {
  if (
    (hit.resultType === "DOCUMENTATION_PAGE" ||
      hit.resultType === "REPOSITORY_DOC") &&
    !hit.locator.pageId
  ) {
    throw new MalformedCodeNavigationResponseError(
      `${hit.resultType} search hit missing required pageId.`,
    );
  }

  if (
    hit.resultType === "REPOSITORY_DOC" &&
    (!hit.locator.repoUrl || !hit.locator.filePath)
  ) {
    throw new MalformedCodeNavigationResponseError(
      "REPOSITORY_DOC search hit missing repo locator fields.",
    );
  }
}

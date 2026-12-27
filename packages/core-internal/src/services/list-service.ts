import { z } from "zod";
import { parseAvailableArtifacts } from "../shared/available-artifacts.js";
import {
  DEFAULT_WAIT_TIMEOUT_MS,
  indexingRequestTimeoutMs,
  isFetchTimeoutError,
} from "../shared/fetch-timeout.js";
import { parseHttpErrorDetail } from "../shared/http-error-detail.js";
import {
  getPrimaryExtensions,
  httpRateLimitError,
  type PkgseerErrorDetails,
  parsePkgseerErrorDetails,
  parseRepositoryUrlRejection,
  type RepositoryUrlRejection,
} from "../shared/pkgseer-error-details.js";
import {
  type PkgseerGraphqlResponse,
  PkgseerTransportError,
  postPkgseerGraphql,
} from "../shared/pkgseer-graphql.js";
import type { ClientHeaderBuilder } from "../shared/request-headers.js";
import {
  ClientUpdateRequiredError,
  isClientUpdateRequiredGraphQLError,
  isGraphQLSchemaMismatchError,
} from "./client-update-required-error.js";
import type { AvailableVersion } from "./code-navigation-service.js";
import { executeWithTokenRefresh } from "./execute-with-token-refresh.js";
import {
  AuthenticationError,
  isTokenRefreshableError,
  SERVER_AUTHENTICATION_REJECTED_MESSAGE,
} from "./githits-service.js";
import {
  type DiscoveryIndexingEstimate,
  INDEXING_ESTIMATES_SELECTION,
  type IndexingDurationEstimate,
  indexingEstimatesSchema,
  parseIndexingDurationEstimate,
} from "./indexing-estimates.js";
import {
  type ServiceDiagnostics,
  withServiceDiagnostics,
} from "./runtime-diagnostics.js";
import type { ServiceRequestOptions } from "./service-request-options.js";
import type { TokenProvider } from "./token-provider.js";
import {
  parseVersionRefRecovery,
  type VersionRefRecovery,
} from "./version-ref-recovery.js";

export type ListFileIntent =
  | "PRODUCTION"
  | "TEST"
  | "BENCHMARK"
  | "EXAMPLE"
  | "GENERATED"
  | "FIXTURE"
  | "BUILD"
  | "VENDOR";

export interface ListParams {
  target: string;
  paths?: string[];
  recursive?: boolean;
  fileTypes?: string[];
  languages?: string[];
  intents?: ListFileIntent[];
  limit?: number;
  after?: string;
  waitTimeoutMs?: number;
  includeDetailedFields: boolean;
  /** Select provenance, indexing timing and empty-package guidance for annotated text. */
  includeTargetProvenance?: boolean;
  /** Select exact read actions for compact site text; detailed fields always include them. */
  includeReadActions?: boolean;
}

export type ListInventoryKind = "SOURCE" | "SITE";
export type ListEntryKind = "FILE" | "PAGE" | "DIRECTORY";
export type ListSiteWaitOutcome =
  | "COMPLETED"
  | "DISCARDED"
  | "CANCELLED"
  | "TIMEOUT"
  | "FAILED"
  | "SUPERSEDED";

export interface ListReadAction {
  target: string;
  path: string | null;
}

export interface ListBrowseAction {
  target: string;
  paths: string[] | null;
}

export type ListAction = ListReadAction | ListBrowseAction;

export interface ListEntry {
  kind: ListEntryKind;
  path: string;
  title?: string | null;
  language?: string | null;
  fileType?: string | null;
  intent?: string | null;
  byteSize?: number | null;
  lineCount?: number | null;
  contentHash?: string | null;
  read?: ListReadAction | null;
  browse?: ListBrowseAction | null;
}

export interface ListAvailableVersion {
  version: string | null;
  ref: string;
}

export interface ListResolution {
  requestedVersion: string | null;
  requestedRef: string | null;
  resolvedRef: string | null;
  commitSha: string | null;
}

export interface ListTargetIdentity {
  kind?: string | null;
  registry?: string | null;
  packageName?: string | null;
  version?: string | null;
  repoUrl?: string | null;
  gitRef: string | null;
  commitSha?: string | null;
  committedAt?: string | null;
  /** Backend package/source assessment, independent of index freshness. */
  releaseCorrespondence?: string | null;
}

export interface ListTargetResolution {
  requested: ListTargetIdentity | null;
  resolvedRequested: ListTargetIdentity | null;
  served: ListTargetIdentity | null;
  freshness: string | null;
  freshnessReason: string | null;
  indexingRef?: string | null;
  availableVersions?: ListAvailableVersion[] | null;
  availableRefs?: ListAvailableVersion[] | null;
  suggestedRefs?: ListAvailableVersion[] | null;
}

export interface ListIndexingEstimate {
  lowerSeconds: number | null;
  upperSeconds: number | null;
  elapsedSeconds: number | null;
  sampleCount: number | null;
  source: string | null;
}

export interface ListSiteJob {
  mode: string | null;
  state: string;
}

export interface ListSiteWait {
  mode: string | null;
  outcome: ListSiteWaitOutcome;
}

export interface ListSitePreparation {
  selected: number;
  enqueued: number;
  activeJobs: ListSiteJob[];
  awaited: ListSiteWait[];
}

export interface ListResult {
  /** Backend-authored empty-package guidance; omitted for unannotated selections. */
  hint?: string | null;
  indexingEstimates?: DiscoveryIndexingEstimate[];
  inventoryKind: ListInventoryKind;
  requestedTarget: string;
  canonicalTarget: string | null;
  entries: ListEntry[];
  hasMore: boolean;
  nextCursor: string | null;
  indexedVersion: string | null;
  resolution?: ListResolution | null;
  targetResolution?: ListTargetResolution | null;
  codeIndexState: string | null;
  indexingStatus: string | null;
  indexingRef: string | null;
  availableVersions?: ListAvailableVersion[] | null;
  indexingEstimate?: ListIndexingEstimate | null;
  inventoryState: "AVAILABLE" | "EMPTY" | null;
  crawlStatus: "IDLE" | "RUNNING" | "COMPLETE" | "FAILED" | null;
  coverageState: "NONE" | "PARTIAL" | "CAPPED" | "COMPLETE" | null;
  coverageReason: string | null;
  preparation: ListSitePreparation | null;
}

export interface ListService {
  list(
    params: ListParams,
    options?: ServiceRequestOptions,
  ): Promise<ListResult>;
}

interface ListServiceRuntime {
  clientHeaders?: ClientHeaderBuilder;
  userAgent?: string;
  clientVersion?: string;
  diagnostics?: ServiceDiagnostics;
}

export class ListAccessError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ListAccessError";
  }
}

export interface ListIndexingErrorMetadata {
  indexingEstimate?: IndexingDurationEstimate;
  availableVersions?: AvailableVersion[];
  package?: string;
}

export class ListGraphQLError extends Error {
  constructor(
    message: string,
    public readonly code?: string,
    public readonly retryable?: boolean,
    public readonly repoUrl?: string,
    public readonly commitSha?: string,
    public readonly indexingRef?: string,
    public readonly hint?: string,
    public readonly indexingMetadata:
      | ListIndexingErrorMetadata
      | undefined = undefined,
    public readonly recovery: VersionRefRecovery | undefined = undefined,
    public readonly metadata: PkgseerErrorDetails | undefined = undefined,
    public readonly repositoryUrlRejection:
      | RepositoryUrlRejection
      | undefined = undefined,
  ) {
    super(message);
    this.name = "ListGraphQLError";
  }
}

export class ListBackendError extends Error {
  constructor(
    message: string,
    public readonly status?: number,
    public readonly graphqlCode?: string,
    public readonly retryable?: boolean,
    public readonly metadata: PkgseerErrorDetails | undefined = undefined,
  ) {
    super(message);
    this.name = "ListBackendError";
  }
}

export class ListNetworkError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "ListNetworkError";
  }
}

export class MalformedListResponseError extends Error {
  constructor(message = "Malformed response from the list service.") {
    super(message);
    this.name = "MalformedListResponseError";
  }
}

const nullableString = z.string().nullable();
const optionalNullableString = nullableString.optional();
const nullableInt = z.number().int().nullable();
const optionalNullableInt = nullableInt.optional();

const listReadActionSchema = z
  .object({ target: z.string().min(1), path: nullableString })
  .nullable();
const listBrowseActionSchema = z
  .object({ target: z.string(), paths: z.array(z.string()).nullable() })
  .nullable();

const listEntrySchema = z.object({
  kind: z.enum(["FILE", "PAGE", "DIRECTORY"]),
  path: z.string(),
  title: optionalNullableString,
  language: optionalNullableString,
  fileType: optionalNullableString,
  intent: optionalNullableString,
  byteSize: optionalNullableInt,
  lineCount: optionalNullableInt,
  contentHash: optionalNullableString,
  read: listReadActionSchema.optional(),
  browse: listBrowseActionSchema.optional(),
});

const availableVersionSchema = z.object({
  version: nullableString,
  ref: z.string(),
});

const resolutionSchema = z.object({
  requestedVersion: nullableString,
  requestedRef: nullableString,
  resolvedRef: nullableString,
  commitSha: nullableString,
});

const targetIdentitySchema = z.object({
  kind: optionalNullableString,
  registry: optionalNullableString,
  packageName: optionalNullableString,
  version: optionalNullableString,
  repoUrl: optionalNullableString,
  gitRef: nullableString,
  commitSha: optionalNullableString,
  committedAt: optionalNullableString,
  releaseCorrespondence: optionalNullableString,
});

const targetResolutionSchema = z.object({
  requested: targetIdentitySchema.nullable(),
  resolvedRequested: targetIdentitySchema.nullable(),
  served: targetIdentitySchema.nullable(),
  freshness: nullableString,
  freshnessReason: nullableString,
  indexingRef: optionalNullableString,
  availableVersions: z.array(availableVersionSchema).nullable().optional(),
  availableRefs: z.array(availableVersionSchema).nullable().optional(),
  suggestedRefs: z.array(availableVersionSchema).nullable().optional(),
});

const indexingEstimateSchema = z.object({
  lowerSeconds: nullableInt,
  upperSeconds: nullableInt,
  elapsedSeconds: nullableInt,
  sampleCount: nullableInt,
  source: nullableString,
});

const sitePreparationSchema = z
  .object({
    selected: z.number().int(),
    enqueued: z.number().int(),
    activeJobs: z.array(z.object({ mode: nullableString, state: z.string() })),
    awaited: z.array(
      z.object({
        mode: nullableString,
        outcome: z.enum([
          "COMPLETED",
          "DISCARDED",
          "CANCELLED",
          "TIMEOUT",
          "FAILED",
          "SUPERSEDED",
        ]),
      }),
    ),
  })
  .nullable();

const listResultSchema = z.object({
  hint: nullableString.optional(),
  indexingEstimates: indexingEstimatesSchema,
  inventoryKind: z.enum(["SOURCE", "SITE"]),
  requestedTarget: z.string(),
  canonicalTarget: nullableString,
  entries: z.array(listEntrySchema),
  hasMore: z.boolean(),
  nextCursor: nullableString,
  indexedVersion: nullableString,
  resolution: resolutionSchema.nullable().optional(),
  targetResolution: targetResolutionSchema.nullable().optional(),
  codeIndexState: nullableString,
  indexingStatus: nullableString,
  indexingRef: nullableString,
  availableVersions: z.array(availableVersionSchema).nullable().optional(),
  indexingEstimate: indexingEstimateSchema.nullable().optional(),
  inventoryState: z.enum(["AVAILABLE", "EMPTY"]).nullable(),
  crawlStatus: z.enum(["IDLE", "RUNNING", "COMPLETE", "FAILED"]).nullable(),
  coverageState: z.enum(["NONE", "PARTIAL", "CAPPED", "COMPLETE"]).nullable(),
  coverageReason: nullableString,
  preparation: sitePreparationSchema,
});

// Compact text omits provenance on the wire. Retain the public nullable
// estimate shape without weakening validation of detailed responses.
const compactListResultSchema = listResultSchema.extend({
  indexingEstimate: indexingEstimateSchema
    .extend({
      sampleCount: nullableInt.default(null),
      source: nullableString.default(null),
    })
    .nullable()
    .optional(),
});

const graphQLErrorSchema = z.object({
  message: z.string(),
  extensions: z.record(z.string(), z.unknown()).optional(),
});

const listGraphQLResponseSchema = z.object({
  data: z
    .object({ list: z.unknown().nullable().optional() })
    .nullable()
    .optional(),
  errors: z.array(graphQLErrorSchema).optional(),
});

const LIST_QUERY = `
query List(
  $target: String!
  $paths: [String!]
  $recursive: Boolean
  $fileTypes: [String!]
  $languages: [String!]
  $intents: [FileIntent!]
  $limit: Int
  $after: String
  $waitTimeoutMs: Int
  $includeDetailedFields: Boolean!
  $includeTargetProvenance: Boolean!
  $includeReadActions: Boolean!
) {
  list(
    target: $target
    paths: $paths
    recursive: $recursive
    fileTypes: $fileTypes
    languages: $languages
    intents: $intents
    limit: $limit
    after: $after
    waitTimeoutMs: $waitTimeoutMs
  ) {
    inventoryKind
    hint @include(if: $includeTargetProvenance)
    ${INDEXING_ESTIMATES_SELECTION}
    requestedTarget
    canonicalTarget
    entries {
      kind
      path
      title @include(if: $includeDetailedFields)
      language @include(if: $includeDetailedFields)
      fileType @include(if: $includeDetailedFields)
      intent @include(if: $includeDetailedFields)
      byteSize @include(if: $includeDetailedFields)
      lineCount @include(if: $includeDetailedFields)
      contentHash @include(if: $includeDetailedFields)
      read: readTarget @include(if: $includeReadActions) {
        target
        path
      }
      browse @include(if: $includeDetailedFields) {
        target
        paths
      }
    }
    hasMore
    nextCursor
    indexedVersion
    resolution @include(if: $includeDetailedFields) {
      requestedVersion
      requestedRef
      resolvedRef
      commitSha
    }
    targetResolution @include(if: $includeTargetProvenance) {
      requested {
        kind
        gitRef
        releaseCorrespondence
        registry
        packageName
        version
        repoUrl
        commitSha @include(if: $includeDetailedFields)
      }
      resolvedRequested {
        repoUrl
        gitRef
        releaseCorrespondence
        commitSha
        committedAt
        kind @include(if: $includeDetailedFields)
        registry
        packageName
        version
      }
      served {
        repoUrl
        gitRef
        releaseCorrespondence
        commitSha
        committedAt
        kind @include(if: $includeDetailedFields)
        registry
        packageName
        version
      }
      freshness
      freshnessReason
      indexingRef @include(if: $includeDetailedFields)
      availableVersions @include(if: $includeDetailedFields) {
        version
        ref
      }
      availableRefs @include(if: $includeDetailedFields) {
        version
        ref
      }
      suggestedRefs @include(if: $includeDetailedFields) {
        version
        ref
      }
    }
    codeIndexState
    indexingStatus
    indexingRef
    availableVersions @include(if: $includeDetailedFields) {
      version
      ref
    }
    indexingEstimate @include(if: $includeTargetProvenance) {
      lowerSeconds
      upperSeconds
      elapsedSeconds
      sampleCount @include(if: $includeDetailedFields)
      source @include(if: $includeDetailedFields)
    }
    inventoryState
    crawlStatus
    coverageState
    coverageReason
    preparation {
      selected
      enqueued
      activeJobs {
        mode
        state
      }
      awaited {
        mode
        outcome: status
      }
    }
  }
}`;

/** Client for the backend's unified package, repository, and site inventory. */
export class ListServiceImpl implements ListService {
  constructor(
    private readonly endpointUrl: string,
    private readonly tokenProvider: TokenProvider,
    private readonly fetchFn: typeof fetch = globalThis.fetch,
    private readonly runtime: ListServiceRuntime = {},
  ) {}

  async list(
    params: ListParams,
    options?: ServiceRequestOptions,
  ): Promise<ListResult> {
    const signal = options?.signal;
    params = {
      ...params,
      waitTimeoutMs: params.waitTimeoutMs ?? DEFAULT_WAIT_TIMEOUT_MS,
    };
    return withServiceDiagnostics(
      this.runtime.diagnostics,
      "list.request",
      () =>
        executeWithTokenRefresh({
          getToken: () => this.tokenProvider.getToken(),
          forceRefresh: () => this.tokenProvider.forceRefresh(),
          shouldRefresh: isTokenRefreshableError,
          signal,
          executeWithToken: (token) => this.executeList(token, params, signal),
        }),
    );
  }

  private async executeList(
    token: string,
    params: ListParams,
    signal: AbortSignal | undefined,
  ): Promise<ListResult> {
    let response: PkgseerGraphqlResponse;
    try {
      response = await postPkgseerGraphql({
        endpointUrl: this.endpointUrl,
        token,
        query: LIST_QUERY,
        timeoutMs: indexingRequestTimeoutMs(
          params.waitTimeoutMs ?? DEFAULT_WAIT_TIMEOUT_MS,
        ),
        variables: buildListVariables(params),
        signal,
        fetchFn: this.fetchFn,
        clientHeaders: this.runtime.clientHeaders,
        userAgent: this.runtime.userAgent,
        diagnostics: this.runtime.diagnostics,
      });
    } catch (cause) {
      if (cause instanceof PkgseerTransportError) {
        throw createListTransportError(cause);
      }
      throw cause;
    }

    if (response.status < 200 || response.status >= 300) {
      throw createListHttpError(response);
    }

    const parsed = listGraphQLResponseSchema.safeParse(response.parsedBody);
    if (!parsed.success) throw new MalformedListResponseError();

    if (parsed.data.errors && parsed.data.errors.length > 0) {
      throw createListGraphQLError(
        parsed.data.errors,
        this.runtime.clientVersion,
        this.runtime.diagnostics,
      );
    }

    const schema = params.includeDetailedFields
      ? listResultSchema
      : compactListResultSchema;
    const resultParsed = schema.safeParse(parsed.data.data?.list);
    if (!resultParsed.success) throw new MalformedListResponseError();
    const result: ListResult = resultParsed.data;
    if (
      (params.includeDetailedFields ||
        params.includeTargetProvenance === true) &&
      result.hint === undefined
    ) {
      throw new MalformedListResponseError(
        "Malformed response from the list service: selected hint is missing.",
      );
    }
    if (
      (params.includeDetailedFields || params.includeReadActions === true) &&
      result.entries.some((entry) => entry.read === undefined)
    ) {
      throw new MalformedListResponseError();
    }
    if (result.hasMore && !result.nextCursor) {
      throw new MalformedListResponseError(
        "Malformed response from the list service: a continuation cursor is missing.",
      );
    }

    return result;
  }
}

function buildListVariables(params: ListParams): Record<string, unknown> {
  return {
    target: params.target,
    ...(params.paths !== undefined ? { paths: params.paths } : {}),
    ...(params.recursive !== undefined ? { recursive: params.recursive } : {}),
    ...(params.fileTypes !== undefined ? { fileTypes: params.fileTypes } : {}),
    ...(params.languages !== undefined ? { languages: params.languages } : {}),
    ...(params.intents !== undefined ? { intents: params.intents } : {}),
    ...(params.limit !== undefined ? { limit: params.limit } : {}),
    ...(params.after !== undefined ? { after: params.after } : {}),
    ...(params.waitTimeoutMs !== undefined
      ? { waitTimeoutMs: params.waitTimeoutMs }
      : {}),
    includeDetailedFields: params.includeDetailedFields,
    includeTargetProvenance:
      params.includeDetailedFields || params.includeTargetProvenance === true,
    includeReadActions:
      params.includeDetailedFields || params.includeReadActions === true,
  };
}

function createListHttpError(response: PkgseerGraphqlResponse): Error {
  const detail = parseHttpErrorDetail(response.responseBody, [
    "message",
    "error",
    "detail",
  ]);
  if (response.status === 401) {
    return new AuthenticationError(
      SERVER_AUTHENTICATION_REJECTED_MESSAGE,
      "server",
    );
  }
  if (response.status === 429) {
    const rateLimit = httpRateLimitError(response.parsedBody);
    return new ListBackendError(
      detail ?? rateLimit.message ?? "Request rate limited.",
      429,
      "RATE_LIMITED",
      true,
      parsePkgseerErrorDetails(rateLimit.extensions),
    );
  }
  if (response.status === 403) {
    return new ListAccessError(detail ?? "List access denied.");
  }
  if (response.status >= 500) {
    return new ListBackendError(
      detail
        ? `Server error (${response.status}): ${detail}`
        : `Server error (${response.status})`,
      response.status,
    );
  }
  return new ListBackendError(
    detail ?? `Request failed with status ${response.status}`,
    response.status,
  );
}

function createListTransportError(error: PkgseerTransportError): Error {
  if (isFetchTimeoutError(error.cause)) {
    return new ListBackendError(
      "List request timed out.",
      undefined,
      "TIMEOUT",
      true,
    );
  }
  return new ListNetworkError(
    "Could not reach the package and documentation service. Check your connection.",
    { cause: error },
  );
}

interface ListGraphQLResponseError {
  message: string;
  extensions?: Record<string, unknown>;
}

function createListGraphQLError(
  errors: ListGraphQLResponseError[],
  clientVersion?: string,
  diagnostics?: ServiceDiagnostics,
): Error {
  const message = errors.map((error) => error.message).join(", ");
  const extensions = getPrimaryExtensions(errors);
  const code =
    typeof extensions?.code === "string" ? extensions.code : undefined;
  const retryable =
    typeof extensions?.retryable === "boolean"
      ? extensions.retryable
      : undefined;

  if (isClientUpdateRequiredGraphQLError({ message, code })) {
    return new ClientUpdateRequiredError(undefined, undefined, clientVersion);
  }

  if (isGraphQLSchemaMismatchError({ message, code })) {
    const sanitized =
      "Backend protocol mismatch. Your CLI may be newer than the server, or the server may require a newer CLI. Run `githits update-check` to verify your installed version. Set GITHITS_DEBUG=code-nav-wire to inspect GraphQL details during local development.";
    return new ListBackendError(
      diagnostics?.isEnabled("code-nav-wire") ? message : sanitized,
      undefined,
      code,
      retryable,
    );
  }

  if (code === "AUTHENTICATION_REQUIRED" || code === "UNAUTHORIZED") {
    return new AuthenticationError(
      SERVER_AUTHENTICATION_REJECTED_MESSAGE,
      "server",
    );
  }
  if (code === "FORBIDDEN" || code === "ACCESS_DENIED") {
    return new ListAccessError(message);
  }

  return new ListGraphQLError(
    message,
    code,
    retryable,
    typeof extensions?.repo_url === "string" ? extensions.repo_url : undefined,
    typeof extensions?.commit_sha === "string"
      ? extensions.commit_sha
      : undefined,
    typeof extensions?.indexing_ref === "string"
      ? extensions.indexing_ref
      : undefined,
    typeof extensions?.hint === "string" ? extensions.hint : undefined,
    {
      indexingEstimate: parseIndexingDurationEstimate(extensions),
      availableVersions: parseAvailableArtifacts(
        extensions?.available_versions ?? extensions?.availableVersions,
      ),
      package:
        typeof extensions?.package === "string"
          ? extensions.package
          : undefined,
    },
    parseVersionRefRecovery(extensions),
    parsePkgseerErrorDetails(extensions),
    parseRepositoryUrlRejection(extensions),
  );
}

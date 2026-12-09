import type { FileIntent } from "@githits/core-internal";

/** Core owns the preparation default for adapters and direct service calls. */
export { DEFAULT_WAIT_TIMEOUT_MS } from "@githits/core-internal/browser";

/**
 * Maximum accepted preparation wait on the TypeScript GraphQL paths.
 * Before raising it, check the producer limit, client deadline and ingress
 * timeouts on the routes that carry the request.
 */
export const MAX_WAIT_TIMEOUT_MS = 210_000;

/** Cap suggested retries for read and legacy navigation. */
export const MAX_READ_RETRY_WAIT_MS = 60_000;

/** Cap suggested retries for search and status, grep, and list. */
export const MAX_INDEXING_RETRY_WAIT_MS = 120_000;

/** Default and maximum line spans enforced by the MCP `read` surface. */
export const MCP_READ_DEFAULT_SPAN = 150;
export const MCP_READ_MAX_SPAN = 300;

/**
 * Sentinel: the caller explicitly asked for "all intents" (CLI
 * `--intent all`, MCP `file_intent: "all"`). Distinct from `undefined`
 * (which means "caller omitted the field") so the shared builders can
 * preserve that choice without guessing.
 *
 * Translates to "omit the GraphQL variable" at the service layer,
 * where omission returns results from every file intent (confirmed
 * against the live backend across both package and repo scopes).
 */
export const FILE_INTENT_ALL: unique symbol = Symbol("FILE_INTENT_ALL");

/**
 * User-facing file_intent input: either a specific intent, the
 * `FILE_INTENT_ALL` sentinel, or `undefined` (no filter requested).
 */
export type FileIntentInput = FileIntent | typeof FILE_INTENT_ALL | undefined;

import { FetchTimeoutError } from "../shared/fetch-timeout.js";

/** Stable message used for service authentication failures. */
export const AUTHENTICATION_REQUIRED_MESSAGE = "Authentication required.";
export const LOCAL_AUTHENTICATION_MISSING_MESSAGE =
  "No local GitHits authentication token found.";
export const SERVER_AUTHENTICATION_REJECTED_MESSAGE =
  "GitHits could not accept the authentication token.";

export type AuthenticationErrorSource = "local" | "server";

/**
 * Error thrown when the API rejects the current authentication token.
 *
 * Hosts add their own recovery guidance when presenting this neutral error.
 */
export class AuthenticationError extends Error {
  readonly source: AuthenticationErrorSource;

  constructor(
    message: string = AUTHENTICATION_REQUIRED_MESSAGE,
    source: AuthenticationErrorSource = "local",
  ) {
    super(message);
    this.name = "AuthenticationError";
    this.source = source;
  }
}

/** Local credential access failed to finish before its deadline. */
export class KeychainReadTimeoutError extends Error {
  constructor() {
    super(
      "System keychain access timed out. Approve any keychain access prompt or unlock the keychain, then retry.",
    );
    this.name = "KeychainReadTimeoutError";
  }
}

/**
 * Error returned when the API asks the client to retry later.
 *
 * `retryAfterSeconds` is derived from the standard Retry-After response
 * header when it contains either delay-seconds or a future HTTP date.
 */
export class ApiRateLimitError extends Error {
  readonly status = 429;
  readonly retryAfterSeconds: number | undefined;

  constructor(
    message: string = "Request rate limited.",
    retryAfterSeconds?: number,
  ) {
    super(message);
    this.name = "ApiRateLimitError";
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

/** The example service returned an HTTP timeout after a possible submission. */
export class ExampleResponseTimeoutError extends Error {
  constructor(readonly appUrl: string) {
    super("The request timed out.");
    this.name = "ExampleResponseTimeoutError";
  }
}

/** The local deadline expired after a possible submission. */
export class GitHitsRequestTimeoutError extends FetchTimeoutError {
  constructor(
    timeoutMs: number,
    cause: unknown,
    readonly appUrl: string,
  ) {
    super(timeoutMs, { cause });
    this.name = "GitHitsRequestTimeoutError";
    this.message =
      "Request to GitHits timed out. A result may already have been saved.";
  }
}

export class ExampleRequestError extends Error {
  constructor(
    readonly code:
      | "NETWORK"
      | "BACKEND_ERROR"
      | "INVALID_ARGUMENT"
      | "ACCESS_DENIED",
    message: string,
    readonly appUrl?: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}

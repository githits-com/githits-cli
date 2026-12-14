import {
  ApiRateLimitError,
  AuthenticationError,
  ExampleRequestError,
  ExampleResponseTimeoutError,
  FetchTimeoutError,
  GitHitsRequestTimeoutError,
  isTokenRefreshTimeout,
  KeychainReadTimeoutError,
  MissingSignInDetailsError,
  OAuthNetworkError,
  OAuthResponseError,
  OAuthTimeoutError,
} from "@githits/core-internal/browser";
import type { MappedError } from "./mapped-error.js";
import { mapProviderReauthenticationError } from "./provider-reauthentication-error-map.js";
import { mapRequestConfigError } from "./request-config-error-map.js";
import { mapTermsAcceptanceError } from "./terms-acceptance-error-map.js";

/**
 * Classify errors from the GitHits API service into the shared envelope used
 * by CLI and MCP callers.
 */
export function mapCredentialError(error: unknown): MappedError | undefined {
  if (error instanceof MissingSignInDetailsError)
    return {
      code: "AUTH_REQUIRED",
      message: error.message,
      retryable: false,
      details: {
        authSource: error.source,
        action: "Sign in again:\n  githits login --force",
      },
    };
  if (error instanceof OAuthResponseError && error.code === "PROTOCOL_ERROR")
    return {
      code: error.code,
      message: error.message,
      retryable: false,
      details: error.details,
    };
  if (error instanceof KeychainReadTimeoutError) {
    return {
      code: "KEYCHAIN_TIMEOUT",
      message: error.message,
      retryable: true,
    };
  }
  if (error instanceof ApiRateLimitError) {
    return {
      code: "RATE_LIMITED",
      message: error.message,
      retryable: true,
      details: {
        status: error.status,
        ...(error.retryAfterSeconds !== undefined
          ? { retryAfterSeconds: error.retryAfterSeconds }
          : {}),
      },
    };
  }

  return undefined;
}

export function mapGitHitsServiceError(
  operation: string,
  error: unknown,
  exampleSurface: "cli" | "mcp" = "mcp",
): MappedError {
  const providerError = mapProviderReauthenticationError(error);
  if (providerError) return providerError;
  const configError = mapRequestConfigError(error);
  if (configError) return configError;
  const termsError = mapTermsAcceptanceError(error);
  if (termsError) return termsError;
  const credentialError = mapCredentialError(error);
  if (credentialError) return credentialError;
  if (error instanceof AuthenticationError) {
    return {
      code: "AUTH_REQUIRED",
      message: error.message,
      retryable: false,
      details: { authSource: error.source },
    };
  }

  if (error instanceof OAuthTimeoutError || isTokenRefreshTimeout(error)) {
    return {
      code: "TIMEOUT",
      message: "The GitHits sign-in service did not respond in time.",
      retryable: true,
      ...(error instanceof OAuthTimeoutError && {
        details: { timeoutMs: error.timeoutMs },
      }),
    };
  }
  if (error instanceof OAuthNetworkError)
    return { code: "NETWORK", message: error.message, retryable: true };
  if (
    error instanceof ExampleRequestError &&
    (error.code === "INVALID_ARGUMENT" || error.code === "ACCESS_DENIED")
  )
    return { code: error.code, message: error.message, retryable: false };
  if (
    error instanceof ExampleRequestError ||
    error instanceof ExampleResponseTimeoutError ||
    error instanceof GitHitsRequestTimeoutError ||
    (operation === "get example" && error instanceof FetchTimeoutError)
  ) {
    const location =
      "appUrl" in error && error.appUrl
        ? `at ${error.appUrl}`
        : "in the GitHits app";
    const action =
      exampleSurface === "cli"
        ? `Open Agent sessions ${location} and allow 5-10 minutes for the example to appear before running again.`
        : `Do not resubmit automatically. Ask the user to check Agent sessions ${location}; the example can take 5-10 minutes to appear.`;
    const reason =
      error instanceof ExampleRequestError
        ? error.message
        : "The request timed out.";
    return {
      code: error instanceof ExampleRequestError ? error.code : "TIMEOUT",
      message: `Failed to get example: ${reason} A result may already have been saved. ${action}`,
      retryable: false,
      ...(error instanceof FetchTimeoutError && {
        details: { timeoutMs: error.timeoutMs },
      }),
    };
  }
  if (error instanceof FetchTimeoutError) {
    return {
      code: "TIMEOUT",
      message:
        error instanceof OAuthTimeoutError
          ? "The GitHits sign-in service did not respond in time."
          : operationFailureMessage(operation, error.message),
      retryable: true,
      details: { timeoutMs: error.timeoutMs },
    };
  }

  const message = error instanceof Error ? error.message : "Unknown error";
  return {
    code: "UNKNOWN",
    message: operationFailureMessage(operation, message),
    retryable: false,
  };
}

function operationFailureMessage(operation: string, message: string): string {
  return `Failed to ${operation}: ${message}`;
}

import {
  ApiRateLimitError,
  AuthenticationError,
  ExampleResponseTimeoutError,
  FetchTimeoutError,
  GitHitsRequestTimeoutError,
  isTokenRefreshTimeout,
  KeychainReadTimeoutError,
} from "@githits/core-internal/browser";
import type { MappedError } from "./mapped-error.js";
import { mapProviderReauthenticationError } from "./provider-reauthentication-error-map.js";
import { mapSessionIdError } from "./session-id-error-map.js";
import { mapTermsAcceptanceError } from "./terms-acceptance-error-map.js";

/**
 * Classify errors from the GitHits API service into the shared envelope used
 * by CLI and MCP callers.
 */
export function mapKeychainReadTimeout(
  error: unknown,
): MappedError | undefined {
  if (error instanceof KeychainReadTimeoutError) {
    return {
      code: "KEYCHAIN_TIMEOUT",
      message: error.message,
      retryable: true,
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
  const sessionError = mapSessionIdError(error);
  if (sessionError) return sessionError;
  const termsError = mapTermsAcceptanceError(error);
  if (termsError) return termsError;
  const keychainError = mapKeychainReadTimeout(error);
  if (keychainError) return keychainError;
  if (error instanceof AuthenticationError) {
    return {
      code: "AUTH_REQUIRED",
      message: error.message,
      retryable: false,
      details: { authSource: error.source },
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

  if (
    error instanceof ExampleResponseTimeoutError ||
    error instanceof GitHitsRequestTimeoutError
  ) {
    const { appUrl } = error;
    const action =
      exampleSurface === "cli"
        ? `Open Agent sessions at ${appUrl} and allow 5-10 minutes for the example to appear before running again.`
        : `Do not resubmit automatically. Ask the user to check Agent sessions at ${appUrl}; the example can take 5-10 minutes to appear.`;
    return {
      code: "TIMEOUT",
      message: `Failed to get example: The request timed out. A result may already have been saved. ${action}`,
      retryable: false,
      ...(error instanceof GitHitsRequestTimeoutError && {
        details: { timeoutMs: error.timeoutMs },
      }),
    };
  }

  if (error instanceof FetchTimeoutError) {
    return {
      code: "TIMEOUT",
      message: operationFailureMessage(operation, error.message),
      retryable: true,
      details: { timeoutMs: error.timeoutMs },
    };
  }

  if (isTokenRefreshTimeout(error)) {
    return {
      code: "TIMEOUT",
      message: "GitHits OAuth request timed out.",
      retryable: true,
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

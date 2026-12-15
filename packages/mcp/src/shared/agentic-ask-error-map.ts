import {
  AgenticAskConnectionError,
  AgenticAskHttpError,
  AgenticAskInterruptedError,
  AgenticAskRequestTimeoutError,
  AgenticAskResponseTooLargeError,
  ApiRateLimitError,
  AuthenticationError,
  FetchTimeoutError,
  isTokenRefreshTimeout,
  KeychainReadTimeoutError,
  MalformedAgenticAskResponseError,
  MissingSignInDetailsError,
  OAuthNetworkError,
  OAuthResponseError,
  OAuthTimeoutError,
} from "@githits/core-internal/browser";
import { mapGitHitsServiceError } from "./githits-service-error-map.js";
import type { MappedError } from "./mapped-error.js";
import { mapProviderReauthenticationError } from "./provider-reauthentication-error-map.js";
import { mapRequestConfigError } from "./request-config-error-map.js";
import { mapTermsAcceptanceError } from "./terms-acceptance-error-map.js";

export interface AgenticAskMappedError {
  mapped: MappedError;
  support?: boolean;
  toolCallId?: string;
  threadId?: string;
}

export const RESEARCH_ACCESS_GUIDANCE =
  "Confirm that your project has Research access. To check whether you need to accept the GitHits terms, use a personal token or sign in to the same GitHits account and run:\n\n  githits settings terms";

/** Describe only the IDs that will be included in this response. */
export function researchSupport(
  ids: AgenticAskMappedError,
  json: boolean,
): string {
  if (!ids.support || !(ids.toolCallId || ids.threadId)) return "";
  const fields = [
    ids.toolCallId && "tool_call_id",
    ids.threadId && "thread_id",
  ].filter(Boolean);
  return ` If you contact support@githits.com about this run, include${json ? ` ${fields.join(" and ")}.` : ":"}`;
}

/** Map transport-neutral Ask failures for both CLI and MCP surfaces. */
export function mapAgenticAskError(
  error: unknown,
  requestThreadId?: string,
): AgenticAskMappedError {
  const providerError = mapProviderReauthenticationError(error);
  if (providerError) return { mapped: providerError };
  const configError = mapRequestConfigError(error);
  if (configError) return { mapped: configError };
  const termsError = mapTermsAcceptanceError(error);
  if (termsError) return { mapped: termsError };

  if (error instanceof AgenticAskInterruptedError)
    return {
      mapped: {
        code: "NETWORK",
        message: error.message,
        retryable: false,
      },
      support: true,
      threadId: error.threadId ?? requestThreadId,
      toolCallId: error.toolCallId,
    };
  if (
    (error instanceof OAuthResponseError && error.code === "PROTOCOL_ERROR") ||
    error instanceof MissingSignInDetailsError ||
    error instanceof OAuthTimeoutError ||
    error instanceof OAuthNetworkError ||
    error instanceof ApiRateLimitError ||
    error instanceof KeychainReadTimeoutError ||
    isTokenRefreshTimeout(error)
  )
    return { mapped: mapGitHitsServiceError("authenticate", error) };
  if (error instanceof AgenticAskHttpError) {
    const message =
      error.code === "ACCESS_DENIED"
        ? `${error.message} ${RESEARCH_ACCESS_GUIDANCE}`
        : error.message;
    const uncertain = error.status >= 500 && !error.retryable;
    return {
      mapped: {
        code: mapHttpErrorCode(error),
        message,
        retryable: error.retryable,
        details: {
          status: error.status,
          ...(error.targetError
            ? {
                targetErrorCode: error.targetError.code,
                hint: error.targetError.hint,
                ...(error.targetError.reason !== undefined
                  ? { reason: error.targetError.reason }
                  : {}),
              }
            : {}),
          ...(error.retryAfterSeconds !== undefined
            ? { retryAfterSeconds: error.retryAfterSeconds }
            : {}),
          ...(error.rateLimitScope !== undefined
            ? { rateLimitScope: error.rateLimitScope }
            : {}),
          ...(error.code === "AUTH_REQUIRED"
            ? { authSource: "server" as const }
            : {}),
        },
      },
      toolCallId: error.toolCallId,
      ...(uncertain && { support: true }),
      threadId: error.threadId ?? (uncertain ? requestThreadId : undefined),
    };
  }
  if (error instanceof AuthenticationError) {
    return {
      mapped: {
        code: "AUTH_REQUIRED",
        message: error.message,
        retryable: false,
        details: { authSource: error.source },
      },
    };
  }
  if (error instanceof FetchTimeoutError)
    error = new AgenticAskRequestTimeoutError(error.timeoutMs);
  if (error instanceof AgenticAskRequestTimeoutError) {
    return {
      mapped: {
        code: "TIMEOUT",
        message: error.message,
        retryable: false,
        details: { timeoutMs: error.timeoutMs },
      },
      toolCallId: error.toolCallId,
      support: true,
      threadId: error.threadId ?? requestThreadId,
    };
  }
  if (error instanceof AgenticAskConnectionError) {
    return {
      mapped: { code: "NETWORK", message: error.message, retryable: true },
    };
  }
  if (
    error instanceof MalformedAgenticAskResponseError ||
    error instanceof AgenticAskResponseTooLargeError
  ) {
    return {
      mapped: {
        code: "PROTOCOL_ERROR",
        message: `${error.message} The run may have completed, so it may still use credits. Running it again may use more credits.`,
        retryable: false,
      },
      toolCallId: error.toolCallId,
      support: true,
      threadId: error.threadId ?? requestThreadId,
    };
  }
  return {
    mapped: {
      code: "UNKNOWN",
      message: "Research failed unexpectedly.",
      retryable: false,
    },
  };
}

function mapHttpErrorCode(error: AgenticAskHttpError): MappedError["code"] {
  switch (error.code) {
    case "INVALID_TARGET":
    case "INVALID_REQUEST":
      return "INVALID_ARGUMENT";
    case "THREAD_NOT_FOUND":
      return "NOT_FOUND";
    case "AUTH_REQUIRED":
      return "AUTH_REQUIRED";
    case "ACCESS_DENIED":
      return "ACCESS_DENIED";
    case "RATE_LIMITED":
      return "RATE_LIMITED";
    case "TIMEOUT":
      return "TIMEOUT";
    case "EXECUTION_FAILED":
    case "SERVICE_UNAVAILABLE":
    case "HTTP_ERROR":
      return "BACKEND_ERROR";
  }
}

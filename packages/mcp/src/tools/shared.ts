import { mapGitHitsServiceError } from "../shared/githits-service-error-map.js";
import type { MappedError } from "../shared/mapped-error.js";
import {
  formatMappedErrorText,
  type MappedErrorTextOptions,
} from "../shared/mapped-error-text.js";
import { withVersionRefRecovery } from "../shared/version-ref-recovery.js";
import {
  errorResult,
  type ToolExecutionContext,
  type ToolResult,
} from "./types.js";

/** Keep the same origin when an agent turns a supplied URL into a tool call. */
export const REPOSITORY_URL_GUIDANCE =
  "For a public repository, pass its full HTTPS URL. GitHits checks whether the host is supported. Preserve the repository origin.";

const LOCAL_MCP_AUTH_ACTION =
  "Run `githits login`, or set GITHITS_API_TOKEN, then retry this tool call.";
const SERVER_MCP_AUTH_ACTION =
  "Re-authenticate with `githits login` or update GITHITS_API_TOKEN if set. If this persists, contact support@githits.com.";

export type {
  McpAuthAction,
  McpAuthActionContext,
  ToolExecutionContext,
  ToolTermsRemediation,
} from "./types.js";

/** Catch service failures while honoring the effective requested output format. */
export async function withErrorHandling<T>(
  operation: string,
  fn: () => Promise<T>,
  context?: ToolExecutionContext,
  format?: "text" | "json",
): Promise<T | ToolResult> {
  try {
    return await fn();
  } catch (error) {
    throwIfCallerCancellation(error, context?.signal);
    return mcpMappedErrorResult(
      mapGitHitsServiceError(operation, error),
      context,
      format,
    );
  }
}

interface ToolErrorEnvelope {
  error: string;
  code: string;
  retryable: boolean;
  details?: MappedError["details"] | { action: string };
}

interface MappableErrorPayload {
  error: string;
  code: string;
  details?: Record<string, unknown>;
}

export function mcpMappedErrorResult(
  mapped: MappedError,
  context?: ToolExecutionContext,
  format?: "text" | "json",
  options?: MappedErrorTextOptions,
): ToolResult {
  if (options?.recovery)
    mapped = withVersionRefRecovery(mapped, options.recovery);
  const payload = buildMcpErrorPayload(mapped, context);
  return errorResult(
    format === "json"
      ? JSON.stringify(payload)
      : formatMappedErrorText(
          { ...mapped, message: payload.error, details: payload.details },
          options,
        ),
  );
}

export function buildMcpErrorPayload(
  mapped: MappedError,
  context?: ToolExecutionContext,
): ToolErrorEnvelope {
  const termsRemediation = getTermsRemediation(mapped, context);
  return {
    error: termsRemediation?.message ?? mapped.message,
    code: mapped.code,
    retryable: mapped.retryable ?? false,
    ...(mapped.code === "AUTH_REQUIRED" || termsRemediation
      ? {
          details: {
            ...(termsRemediation
              ? {
                  action: termsRemediation.action,
                  ...(mapped.details ?? {}),
                }
              : {
                  ...(mapped.details ?? {}),
                  action: mcpAuthAction(
                    mapped.details?.authSource,
                    context,
                    mapped.details?.action,
                  ),
                }),
          },
        }
      : mapped.details
        ? { details: mapped.details }
        : {}),
  };
}

export function addLocalMcpAuthAction<T extends MappableErrorPayload>(
  payload: T,
  context?: ToolExecutionContext,
): T {
  const termsRemediation =
    payload.code === "TERMS_ACCEPTANCE_REQUIRED"
      ? getTermsRemediation(payload as unknown as MappedError, context)
      : undefined;
  if (payload.code !== "AUTH_REQUIRED" && !termsRemediation) return payload;
  return {
    ...payload,
    details: {
      ...(termsRemediation
        ? {
            action: termsRemediation.action,
            ...(payload.details ?? {}),
          }
        : {
            ...(payload.details ?? {}),
            action: mcpAuthAction(
              payload.details?.authSource,
              context,
              payload.details?.action,
            ),
          }),
    },
    ...(termsRemediation ? { error: termsRemediation.message } : {}),
  };
}

function mcpAuthAction(
  authSource: unknown,
  context?: ToolExecutionContext,
  action?: unknown,
): string {
  const defaultAction =
    authSource === "server"
      ? SERVER_MCP_AUTH_ACTION
      : typeof action === "string"
        ? action
        : LOCAL_MCP_AUTH_ACTION;
  const configuredAction = context?.authAction;
  if (!configuredAction) return defaultAction;
  if (typeof configuredAction === "string") return configuredAction;
  return configuredAction({ authSource, defaultAction });
}

function getTermsRemediation(
  mapped: MappedError,
  context?: ToolExecutionContext,
): ToolExecutionContext["termsRemediation"] {
  if (mapped.code !== "TERMS_ACCEPTANCE_REQUIRED") return undefined;
  if (context?.termsRemediation) return context.termsRemediation;
  const acceptanceUrl = mapped.details?.acceptanceUrl;
  if (!acceptanceUrl) return undefined;
  return {
    message: `Terms acceptance required. Review and accept the current terms at ${acceptanceUrl}, then retry.`,
    action: acceptanceUrl,
  };
}

export function throwIfCallerCancellation(
  error: unknown,
  signal: AbortSignal | undefined,
): void {
  if (signal?.aborted && (error === signal.reason || isAbortError(error))) {
    throw error;
  }
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

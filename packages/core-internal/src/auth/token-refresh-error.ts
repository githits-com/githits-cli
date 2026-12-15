import { AuthenticationError } from "../services/githits-service-errors.js";
import { parseHttpErrorDetail } from "../shared/http-error-detail.js";

/** The saved session lacks the registration needed for refresh. */
export class MissingSignInDetailsError extends AuthenticationError {
  constructor(readonly environmentReminder = "") {
    super(
      "GitHits could not refresh your sign-in because saved sign-in details are missing or unreadable.",
      "local",
    );
  }
}

/** Safe response diagnostics, without issuer-supplied bodies or status text. */
export class OAuthResponseError extends Error {
  readonly code: "BACKEND_ERROR" | "PROTOCOL_ERROR";
  readonly retryable: boolean;
  readonly details?: { action: string };

  constructor(message: string, status?: number) {
    super(message);
    this.name = "OAuthResponseError";
    this.code = status === undefined ? "PROTOCOL_ERROR" : "BACKEND_ERROR";
    this.retryable = status !== undefined && status >= 500;
    if (status === undefined) {
      this.details = {
        action: "If this keeps happening, contact support@githits.com.",
      };
    }
  }
}

export class TokenRefreshError extends Error {
  readonly status: number;
  readonly body: string;
  readonly oauthError: string | undefined;
  readonly oauthErrorDescription: string | undefined;

  constructor(status: number, body: string) {
    const details = parseOAuthErrorBody(body);
    const description = parseHttpErrorDetail(body, OAUTH_ERROR_DETAIL_FIELDS);
    super(
      description
        ? `Token refresh failed with HTTP ${status}: ${description}`
        : `Token refresh failed with HTTP ${status}`,
    );
    this.name = "TokenRefreshError";
    this.status = status;
    this.body = body;
    this.oauthError = details.oauthError;
    this.oauthErrorDescription = details.oauthErrorDescription;
  }
}

export function parseOAuthErrorBody(body: string): {
  oauthError: string | undefined;
  oauthErrorDescription: string | undefined;
} {
  try {
    const parsed = JSON.parse(body) as Record<string, unknown>;
    return {
      // OAuth uses error; Supabase's legacy and versioned HTTP envelopes use
      // error_code and code respectively. Numeric code values are HTTP status.
      oauthError:
        stringField(parsed.error) ??
        stringField(parsed.error_code) ??
        stringField(parsed.code),
      oauthErrorDescription:
        stringField(parsed.error_description) ??
        stringField(parsed.errorDescription) ??
        stringField(parsed.message) ??
        stringField(parsed.msg),
    };
  } catch {
    return {
      oauthError: undefined,
      oauthErrorDescription: undefined,
    };
  }
}

function stringField(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined;
}

export const OAUTH_ERROR_DETAIL_FIELDS = [
  "detail",
  "error_description",
  "message",
  "msg",
  "error",
] as const;

export function isTokenRefreshTimeout(error: unknown): boolean {
  return error instanceof TokenRefreshError && error.status === 504;
}

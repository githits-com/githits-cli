import {
  ApiRateLimitError,
  AuthenticationError,
  fetchWithTimeout,
  getGitHitsEnvironment,
  isFetchTimeoutError,
  LOCAL_AUTHENTICATION_MISSING_MESSAGE,
  parseRetryAfterSeconds,
  SERVER_AUTHENTICATION_REJECTED_MESSAGE,
  ServiceUrlConfigError,
  type TokenProvider,
  validateServiceUrl,
} from "@githits/core-internal";
import { z } from "zod";

export const DEFAULT_ACCOUNTS_URL = "https://accounts.githits.com";

// Strip unknown fields so additive account API changes remain compatible with
// older CLI versions while every field this version consumes stays validated.
const SETTINGS_SCHEMA = z.object({
  user_id: z.uuid(),
  default_language_id: z.uuid().nullable(),
  license_mode: z.enum(["safe", "yolo", "custom"]),
  blocked_license_ids: z.array(z.uuid()).nullable(),
  marketing_email_opted_out: z.boolean(),
  example_generation_limit: z.number().int().nonnegative().nullable(),
  terms_required: z.boolean(),
});

export type Settings = z.infer<typeof SETTINGS_SCHEMA>;
export type LicenseMode = Settings["license_mode"];

export interface SettingsPatch {
  default_language_id?: string | null;
  license_mode?: LicenseMode;
  blocked_license_ids?: string[] | null;
  marketing_email_opted_out?: boolean;
}

export interface SettingsService {
  getSettings(): Promise<Settings>;
  updateSettings(patch: SettingsPatch): Promise<Settings>;
  acceptTerms(): Promise<Settings>;
}

export class SettingsError extends Error {
  constructor(
    readonly code:
      | "NETWORK"
      | "BACKEND_ERROR"
      | "INVALID_ARGUMENT"
      | "ACCESS_DENIED"
      | "NOT_FOUND"
      | "PROTOCOL_ERROR",
    message: string,
  ) {
    super(message);
  }
  get retryable(): boolean {
    return this.code === "NETWORK" || this.code === "BACKEND_ERROR";
  }
}

/** CLI-only client for the self-scoped canonical account settings API. */
export class SettingsServiceImpl implements SettingsService {
  constructor(
    private readonly accountsUrl: string,
    private readonly tokenProvider: TokenProvider,
    private readonly fetchFn: typeof fetch = globalThis.fetch,
  ) {}

  async getSettings(): Promise<Settings> {
    return this.request("", "GET");
  }

  async updateSettings(patch: SettingsPatch): Promise<Settings> {
    return this.request("", "PATCH", patch);
  }

  async acceptTerms(): Promise<Settings> {
    return this.request("/terms/accept", "POST", {});
  }

  private async request(
    suffix: string,
    method: "GET" | "PATCH" | "POST",
    body?: object,
  ): Promise<Settings> {
    const token = await this.tokenProvider.getToken();
    if (!token) {
      throw new AuthenticationError(
        LOCAL_AUTHENTICATION_MISSING_MESSAGE,
        "local",
      );
    }

    const accountsUrl = validateAccountsUrl(this.accountsUrl).replace(
      /\/+$/,
      "",
    );
    let response: Response;
    let rejected: Response | undefined;
    let text: string;
    try {
      ({ response, text } = await fetchWithTimeout(
        `${accountsUrl}/functions/v1/settings/me${suffix}`,
        {
          method,
          redirect: "manual",
          headers: {
            Accept: "application/json",
            Authorization: `Bearer ${token}`,
            ...(body === undefined
              ? {}
              : { "Content-Type": "application/json" }),
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        },
        { fetchFn: this.fetchFn },
        async (response) => {
          if (response.status === 401 || response.status === 429) {
            void response.body?.cancel().catch(() => undefined);
            return { response, text: "" };
          }
          if (!response.ok) rejected = response;
          return { response, text: await response.text() };
        },
      ));
    } catch (cause) {
      // The rejection is authoritative even when its optional detail stalls.
      if (rejected) {
        response = rejected;
        text = "";
      } else {
        if (isFetchTimeoutError(cause)) throw cause;
        throw new SettingsError(
          "NETWORK",
          "Could not reach GitHits account settings. Check your connection and GITHITS_ACCOUNTS_URL, then try again.",
        );
      }
    }
    if (response.status === 401) {
      throw new AuthenticationError(
        SERVER_AUTHENTICATION_REJECTED_MESSAGE,
        "server",
      );
    }
    if (!response.ok) {
      const status = response.status;
      if (status === 429)
        throw new ApiRateLimitError(
          "GitHits account settings request rate limited.",
          parseRetryAfterSeconds(
            response.headers.get("Retry-After"),
            Date.now(),
          ),
        );
      throw new SettingsError(
        status >= 500
          ? "BACKEND_ERROR"
          : status === 403
            ? "ACCESS_DENIED"
            : status === 404
              ? "NOT_FOUND"
              : "INVALID_ARGUMENT",
        parseSettingsError(status, text),
      );
    }

    let payload: unknown;
    try {
      payload = JSON.parse(text);
    } catch {
      throw new SettingsError(
        "PROTOCOL_ERROR",
        "GitHits returned an invalid settings response.",
      );
    }
    const parsed = SETTINGS_SCHEMA.safeParse(payload);
    if (!parsed.success) {
      throw new SettingsError(
        "PROTOCOL_ERROR",
        "GitHits returned an invalid settings response.",
      );
    }
    return parsed.data;
  }
}

export function getAccountsUrl(
  env: Record<string, string | undefined> = process.env,
): string {
  const defaultUrl =
    getGitHitsEnvironment(env) === "dev"
      ? "https://zcwquvryvmjuwckxdevg.supabase.co"
      : DEFAULT_ACCOUNTS_URL;
  return validateAccountsUrl(env.GITHITS_ACCOUNTS_URL ?? defaultUrl);
}

/** Settings appends its route to the configured Accounts base. */
export function validateAccountsUrl(value: string): string {
  const url = new URL(validateServiceUrl(value, "GITHITS_ACCOUNTS_URL"));
  if (
    url.username ||
    url.password ||
    url.href.includes("?") ||
    url.href.includes("#")
  ) {
    throw new ServiceUrlConfigError(
      "Invalid GITHITS_ACCOUNTS_URL: remove userinfo, query and fragment.",
    );
  }
  return value;
}

function parseSettingsError(status: number, text: string): string {
  const fallback = `Account settings request failed with status ${status}.`;
  let payload: unknown;
  try {
    payload = JSON.parse(text);
  } catch {
    return fallback;
  }
  if (!payload || typeof payload !== "object") return fallback;
  const record = payload as Record<string, unknown>;
  const detail = record.error ?? record.message ?? record.reason;
  return typeof detail === "string" && detail.trim() ? detail : fallback;
}

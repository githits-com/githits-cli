import { createServer, type Server, type ServerResponse } from "node:http";
import type { Socket } from "node:net";
import {
  DEFAULT_FETCH_TIMEOUT_MS,
  fetchWithTimeout,
  generateCodeChallenge,
  generateCodeVerifier,
  generateState,
  parseHttpErrorDetail,
  validateServiceUrl,
} from "@githits/core-internal";
import { z } from "zod";

/**
 * OAuth Authorization Server metadata from .well-known endpoint.
 */
import { errorHtml, RETRY_CTA, successHtml } from "./auth-callback-pages.js";

export interface OAuthMetadata {
  authorizationEndpoint: string;
  tokenEndpoint: string;
  registrationEndpoint: string;
}

/**
 * PKCE parameters generated for auth flow.
 */
export interface PkceParams {
  verifier: string;
  challenge: string;
  state: string;
}

/**
 * Parameters for building authorization URL.
 */
export interface BuildAuthUrlParams {
  authorizationEndpoint: string;
  clientId: string;
  redirectUri: string;
  state: string;
  codeChallenge: string;
}

export type CallbackResult = CallbackSuccessResult | CallbackFailureResult;

/**
 * Successful OAuth callback with valid code and state.
 */
export interface CallbackSuccessResult {
  type: "success";
  code: string;
  state: string;
}

/**
 * OAuth callback failed before token exchange.
 */
export interface CallbackFailureResult {
  type: "oauth_error" | "invalid_callback" | "state_mismatch";
  message: string;
}

export interface CallbackEvaluationInput {
  code: string | null;
  state: string | null;
  error: string | null;
  errorDescription: string | null;
  expectedState: string;
}

export interface CallbackEvaluationOutput {
  statusCode: number;
  html: string;
  result: CallbackResult;
}

/**
 * Parameters for exchanging authorization code for tokens.
 */
export interface ExchangeParams {
  tokenEndpoint: string;
  clientId: string;
  clientSecret: string;
  code: string;
  codeVerifier: string;
  redirectUri: string;
}

/**
 * Parameters for refreshing an access token.
 */
export interface RefreshParams {
  tokenEndpoint: string;
  clientId: string;
  clientSecret: string;
  refreshToken: string;
}

/**
 * Token response from OAuth token endpoint.
 */
export interface TokenResponse {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
}

export interface RefreshTokenResponse {
  accessToken: string;
  refreshToken?: string;
  expiresIn: number;
}

export type TerminalRefreshFailureReason =
  | "invalid_client"
  | "invalid_refresh_token";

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

/**
 * Parameters for DCR registration.
 */
export interface RegisterClientParams {
  registrationEndpoint: string;
  redirectUris: readonly string[];
}

/**
 * Service interface for OAuth authentication operations.
 */
export interface AuthService {
  /** Discover OAuth endpoints from .well-known */
  discoverEndpoints(mcpBaseUrl: string): Promise<OAuthMetadata>;

  /** Register CLI as OAuth client via DCR */
  registerClient(
    params: RegisterClientParams,
  ): Promise<{ clientId: string; clientSecret: string }>;

  /** Generate PKCE parameters for auth flow */
  generatePkceParams(): PkceParams;

  /** Build authorization URL for browser redirect */
  buildAuthUrl(params: BuildAuthUrlParams): string;

  /** Start local callback server, resolves when callback received */
  startCallbackServer(
    port: number,
    expectedState: string,
  ): Promise<CallbackServerHandle>;

  /** Exchange authorization code for tokens */
  exchangeCodeForTokens(params: ExchangeParams): Promise<TokenResponse>;

  /** Refresh an expired access token */
  refreshAccessToken(params: RefreshParams): Promise<RefreshTokenResponse>;
}

export interface CallbackServerHandle {
  result: Promise<CallbackResult>;
  close(): Promise<void>;
}

/**
 * Production implementation of AuthService using OAuth PKCE with DCR.
 */
export class AuthServiceImpl implements AuthService {
  constructor(
    private readonly fetchFn?: typeof fetch,
    private readonly fetchTimeoutMs: number = DEFAULT_FETCH_TIMEOUT_MS,
  ) {}

  async discoverEndpoints(mcpBaseUrl: string): Promise<OAuthMetadata> {
    const validatedBaseUrl = validateServiceUrl(mcpBaseUrl, "GITHITS_MCP_URL");
    const url = `${validatedBaseUrl.replace(/\/+$/, "")}/.well-known/oauth-authorization-server`;
    const response = await fetchWithTimeout(url, {}, this.fetchOptions());

    if (!response.ok) {
      throw new Error(
        `Failed to discover OAuth endpoints: ${response.status} ${response.statusText}`,
      );
    }

    const data = await readJsonResponse(
      response,
      "OAuth metadata response was not valid JSON.",
    );
    const parsed = OAUTH_METADATA_SCHEMA.safeParse(data);
    if (!parsed.success) {
      throw new Error("OAuth metadata missing required endpoints");
    }

    return {
      authorizationEndpoint: validateServiceUrl(
        parsed.data.authorization_endpoint,
        "OAuth authorization endpoint",
      ),
      tokenEndpoint: validateServiceUrl(
        parsed.data.token_endpoint,
        "OAuth token endpoint",
      ),
      registrationEndpoint: validateServiceUrl(
        parsed.data.registration_endpoint,
        "OAuth registration endpoint",
      ),
    };
  }

  async registerClient(
    params: RegisterClientParams,
  ): Promise<{ clientId: string; clientSecret: string }> {
    const registrationEndpoint = validateServiceUrl(
      params.registrationEndpoint,
      "OAuth registration endpoint",
    );
    const response = await fetchWithTimeout(
      registrationEndpoint,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          client_name: "GitHits CLI",
          redirect_uris: params.redirectUris,
          grant_types: ["authorization_code", "refresh_token"],
          response_types: ["code"],
          token_endpoint_auth_method: "client_secret_post",
        }),
      },
      this.fetchOptions(),
    );

    if (!response.ok) {
      const body = await response.text().catch(() => "");
      const detail = parseHttpErrorDetail(body, OAUTH_ERROR_DETAIL_FIELDS);
      throw new Error(
        `Client registration failed with HTTP ${response.status}.${detail ? ` ${detail}` : ""}`,
      );
    }

    const data = await readJsonResponse(
      response,
      "Client registration response was not valid JSON.",
    );
    const parsed = CLIENT_REGISTRATION_SCHEMA.safeParse(data);
    if (!parsed.success) {
      throw new Error("Client registration response missing required fields");
    }

    return {
      clientId: parsed.data.client_id,
      clientSecret: parsed.data.client_secret,
    };
  }

  generatePkceParams(): PkceParams {
    const verifier = generateCodeVerifier();
    return {
      verifier,
      challenge: generateCodeChallenge(verifier),
      state: generateState(),
    };
  }

  buildAuthUrl(params: BuildAuthUrlParams): string {
    const url = new URL(params.authorizationEndpoint);
    url.searchParams.set("response_type", "code");
    url.searchParams.set("client_id", params.clientId);
    url.searchParams.set("redirect_uri", params.redirectUri);
    url.searchParams.set("state", params.state);
    url.searchParams.set("code_challenge", params.codeChallenge);
    url.searchParams.set("code_challenge_method", "S256");
    return url.toString();
  }

  startCallbackServer(
    port: number,
    expectedState: string,
  ): Promise<CallbackServerHandle> {
    const server = createServer();
    const connections = new Set<Socket>();
    let callbackHandled = false;
    let resolved = false;

    server.on("connection", (socket) => {
      connections.add(socket);
      socket.once("close", () => connections.delete(socket));
    });

    const result = new Promise<CallbackResult>((resolve) => {
      server.on("request", (req, res) => {
        const address = server.address();
        const actualPort =
          typeof address === "object" && address !== null ? address.port : port;
        const url = new URL(req.url ?? "", `http://127.0.0.1:${actualPort}`);

        // Browsers frequently request favicon right after loading callback page.
        // Keep this endpoint quiet to avoid noisy follow-up errors.
        if (url.pathname === "/favicon.ico") {
          res.writeHead(204);
          res.end();
          return;
        }

        // Only handle /callback path
        if (url.pathname !== "/callback") {
          if (callbackHandled) {
            sendHtmlResponse(
              res,
              200,
              successHtml("You're already signed in."),
            );
            return;
          }
          sendHtmlResponse(
            res,
            404,
            errorHtml(
              "Invalid callback path.",
              "Run `githits login` to start authentication.",
            ),
          );
          return;
        }

        const code = url.searchParams.get("code");
        const state = url.searchParams.get("state");
        const error = url.searchParams.get("error");
        const errorDescription = url.searchParams.get("error_description");
        const evaluation = evaluateCallback({
          code,
          state,
          error,
          errorDescription,
          expectedState,
        });
        callbackHandled = true;
        const settle = (): void => {
          if (!resolved) {
            resolved = true;
            resolve(evaluation.result);
          }
        };
        res.once("finish", settle);
        res.once("close", settle);
        sendHtmlResponse(res, evaluation.statusCode, evaluation.html);
      });
    });

    return new Promise<CallbackServerHandle>((resolve, reject) => {
      const onError = (err: Error) => {
        reject(new Error(`Failed to start callback server: ${err.message}`));
      };
      server.once("error", onError);
      server.listen(port, "127.0.0.1", () => {
        server.off("error", onError);
        server.on("error", () => {});
        resolve({
          result,
          close: () => closeCallbackServerConnections(server, connections),
        });
      });
    });
  }

  async exchangeCodeForTokens(params: ExchangeParams): Promise<TokenResponse> {
    const body = new URLSearchParams({
      grant_type: "authorization_code",
      client_id: params.clientId,
      client_secret: params.clientSecret,
      code: params.code,
      code_verifier: params.codeVerifier,
      redirect_uri: params.redirectUri,
    });

    const tokenEndpoint = validateServiceUrl(
      params.tokenEndpoint,
      "OAuth token endpoint",
    );
    const response = await fetchWithTimeout(
      tokenEndpoint,
      {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: body.toString(),
      },
      this.fetchOptions(),
    );

    if (!response.ok) {
      const body = await response.text().catch(() => "");
      const detail = parseHttpErrorDetail(body, OAUTH_ERROR_DETAIL_FIELDS);
      throw new Error(
        `Token exchange failed with HTTP ${response.status}.${detail ? ` ${detail}` : ""}`,
      );
    }

    return parseTokenResponse(
      await readJsonResponse(
        response,
        "Token exchange response was not valid JSON.",
      ),
    );
  }

  async refreshAccessToken(
    params: RefreshParams,
  ): Promise<RefreshTokenResponse> {
    const body = new URLSearchParams({
      grant_type: "refresh_token",
      client_id: params.clientId,
      client_secret: params.clientSecret,
      refresh_token: params.refreshToken,
    });

    const tokenEndpoint = validateServiceUrl(
      params.tokenEndpoint,
      "OAuth token endpoint",
    );
    const response = await fetchWithTimeout(
      tokenEndpoint,
      {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: body.toString(),
      },
      this.fetchOptions(),
    );

    if (!response.ok) {
      const error = await response.text();
      throw new TokenRefreshError(response.status, error);
    }

    return parseRefreshTokenResponse(
      await readJsonResponse(
        response,
        "Token refresh response was not valid JSON.",
      ),
    );
  }

  private fetchOptions(): {
    fetchFn?: typeof fetch;
    timeoutMs: number;
  } {
    return {
      fetchFn: this.fetchFn,
      timeoutMs: this.fetchTimeoutMs,
    };
  }
}

/**
 * Identify rejected refresh credentials from OAuth client-error responses.
 * OAuth and Supabase refresh codes identify rejection independently of prose.
 */
export function classifyTerminalRefreshError(
  error: unknown,
): TerminalRefreshFailureReason | undefined {
  if (
    !(error instanceof TokenRefreshError) ||
    error.status < 400 ||
    error.status >= 500
  ) {
    return undefined;
  }

  const oauthError = error.oauthError?.toLowerCase();
  switch (oauthError) {
    case "invalid_grant":
    case "refresh_token_not_found":
    case "refresh_token_already_used":
    case "session_not_found":
    case "session_expired":
      return "invalid_refresh_token";
  }

  const text = [
    error.oauthError,
    error.oauthErrorDescription,
    error.body,
    error.message,
  ]
    .filter((part): part is string => typeof part === "string")
    .join(" ")
    .toLowerCase();

  if (
    oauthError === "invalid_client" ||
    text.includes("client not found") ||
    text.includes("client id not found") ||
    text.includes("client_id not found") ||
    text.includes("oauth client not found") ||
    text.includes("client does not match") ||
    text.includes("client authentication required") ||
    text.includes("invalid client credentials")
  ) {
    return "invalid_client";
  }

  return undefined;
}

function parseOAuthErrorBody(body: string): {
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

const OAUTH_ERROR_DETAIL_FIELDS = [
  "detail",
  "error_description",
  "message",
  "msg",
  "error",
] as const;

const OAUTH_METADATA_SCHEMA = z.object({
  authorization_endpoint: z.string().min(1),
  token_endpoint: z.string().min(1),
  registration_endpoint: z.string().min(1),
});

const CLIENT_REGISTRATION_SCHEMA = z.object({
  client_id: z.string().min(1),
  client_secret: z.string().min(1),
});

const EXPIRES_IN_SCHEMA = z
  .union([
    z.number(),
    z
      .string()
      .trim()
      .regex(/^\d+(?:\.\d+)?$/)
      .transform(Number),
  ])
  .pipe(z.number().positive());

const TOKEN_RESPONSE_SCHEMA = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1),
  expires_in: EXPIRES_IN_SCHEMA.optional(),
});

const REFRESH_TOKEN_RESPONSE_SCHEMA = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1).optional(),
  expires_in: EXPIRES_IN_SCHEMA.optional(),
});

async function readJsonResponse(
  response: Response,
  message: string,
): Promise<unknown> {
  try {
    return await response.json();
  } catch (cause) {
    throw new Error(message, { cause });
  }
}

function parseTokenResponse(data: unknown): TokenResponse {
  const parsed = TOKEN_RESPONSE_SCHEMA.safeParse(data);
  if (!parsed.success) {
    throw new Error("Token response missing required fields");
  }
  return {
    accessToken: parsed.data.access_token,
    refreshToken: parsed.data.refresh_token,
    expiresIn: parsed.data.expires_in ?? 3600,
  };
}

function parseRefreshTokenResponse(data: unknown): RefreshTokenResponse {
  const parsed = REFRESH_TOKEN_RESPONSE_SCHEMA.safeParse(data);
  if (!parsed.success) {
    throw new Error("Token response missing required fields");
  }
  return {
    accessToken: parsed.data.access_token,
    refreshToken: parsed.data.refresh_token,
    expiresIn: parsed.data.expires_in ?? 3600,
  };
}

const KNOWN_OAUTH_ERROR_MESSAGES: Record<string, string> = {
  access_denied: "Access was denied.",
};

function describeOauthError(code: string, description: string | null): string {
  const mapped = KNOWN_OAUTH_ERROR_MESSAGES[code];
  if (mapped) return mapped;
  if (description) {
    return /[.!?]$/.test(description) ? description : `${description}.`;
  }
  return "Something went wrong while signing in.";
}

export function evaluateCallback(
  input: CallbackEvaluationInput,
): CallbackEvaluationOutput {
  if (input.error) {
    const message = input.errorDescription
      ? `${input.error}: ${input.errorDescription}`
      : input.error;
    const browserMessage = describeOauthError(
      input.error,
      input.errorDescription,
    );
    return {
      statusCode: 200,
      html: errorHtml(browserMessage, input.error, RETRY_CTA),
      result: { type: "oauth_error", message },
    };
  }

  if (input.code && input.state) {
    if (input.state !== input.expectedState) {
      return {
        statusCode: 400,
        html: errorHtml(
          "Sign-in could not be verified for security reasons.",
          undefined,
          RETRY_CTA,
        ),
        result: {
          type: "state_mismatch",
          message: "Security validation failed (state mismatch)",
        },
      };
    }

    return {
      statusCode: 200,
      html: successHtml(),
      result: { type: "success", code: input.code, state: input.state },
    };
  }

  return {
    statusCode: 400,
    html: errorHtml(
      "Sign-in did not complete correctly.",
      undefined,
      RETRY_CTA,
    ),
    result: {
      type: "invalid_callback",
      message: "Authentication callback missing required parameters",
    },
  };
}

function sendHtmlResponse(
  res: ServerResponse,
  statusCode: number,
  html: string,
): void {
  res.writeHead(statusCode, { "Content-Type": "text/html; charset=utf-8" });
  res.end(html);
}

/** Stop accepting callbacks and destroy every temporary callback connection. */
function closeCallbackServerConnections(
  server: Server,
  connections: Set<Socket>,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const destroyConnections = (): void => {
      for (const socket of connections) socket.destroy();
    };
    if (!server.listening) {
      destroyConnections();
      resolve();
      return;
    }
    server.close((error) => {
      if (error) reject(error);
      else resolve();
    });
    destroyConnections();
  });
}

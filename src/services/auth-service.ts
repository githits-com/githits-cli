import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo, Socket } from "node:net";
import {
  ApiRateLimitError,
  DEFAULT_FETCH_TIMEOUT_MS,
  FetchTimeoutError,
  fetchWithTimeout,
  generateCodeChallenge,
  generateCodeVerifier,
  generateState,
  OAUTH_ERROR_DETAIL_FIELDS,
  OAuthNetworkError,
  OAuthResponseError,
  OAuthTimeoutError,
  parseHttpErrorDetail,
  parseOAuthErrorBody,
  parseRetryAfterSeconds,
  ServiceUrlConfigError,
  TokenRefreshError,
  validateServiceUrl,
} from "@githits/core-internal";
import { z } from "zod";
import { errorHtml, RETRY_CTA, successHtml } from "./auth-callback-pages.js";

export { OAuthResponseError, TokenRefreshError };

/**
 * OAuth Authorization Server metadata from .well-known endpoint.
 */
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

export class TokenExchangeError extends Error {
  readonly rejectedClient: boolean;

  constructor(status: number, body: string) {
    const detail = parseHttpErrorDetail(body, OAUTH_ERROR_DETAIL_FIELDS);
    super(
      `Token exchange failed with HTTP ${status}.${detail ? ` ${detail}` : ""}`,
    );
    this.name = "TokenExchangeError";
    const { oauthError, oauthErrorDescription } = parseOAuthErrorBody(body);
    this.rejectedClient =
      status >= 400 &&
      status < 500 &&
      isRejectedOAuthClient(
        oauthError?.toLowerCase(),
        oauthErrorDescription,
        body,
        detail,
      );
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

export class CallbackPortInUseError extends Error {
  constructor(port: number) {
    super(`Port ${port} is already in use.`);
  }
}

export interface CallbackServerHandle {
  port: number;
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
    const url = discoveryBase(mcpBaseUrl);
    url.pathname = `${url.pathname.replace(/\/+$/, "")}/.well-known/oauth-authorization-server`;
    url.search = "";
    url.hash = "";
    const { response, text } = await this.oauthRequest(url.href, {});

    if (!response.ok) {
      throw new OAuthResponseError(
        `The GitHits sign-in service returned HTTP ${response.status}.`,
        response.status,
      );
    }

    const data = parseSignInResponse(text, OAUTH_METADATA_SCHEMA);
    return {
      authorizationEndpoint: discoveredUrl(data.authorization_endpoint),
      tokenEndpoint: discoveredUrl(data.token_endpoint),
      registrationEndpoint: discoveredUrl(data.registration_endpoint),
    };
  }

  async registerClient(
    params: RegisterClientParams,
  ): Promise<{ clientId: string; clientSecret: string }> {
    const registrationEndpoint = validateServiceUrl(
      params.registrationEndpoint,
      "GitHits sign-in service URL",
    );
    const { response, text } = await this.oauthRequest(registrationEndpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        client_name: "GitHits CLI",
        redirect_uris: params.redirectUris,
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "client_secret_post",
      }),
    });

    if (!response.ok) {
      const body = text;
      const detail = parseHttpErrorDetail(body, OAUTH_ERROR_DETAIL_FIELDS);
      throw new Error(
        `Client registration failed with HTTP ${response.status}.${detail ? ` ${detail}` : ""}`,
      );
    }

    const data = parseSignInResponse(text, CLIENT_REGISTRATION_SCHEMA);
    return {
      clientId: data.client_id,
      clientSecret: data.client_secret,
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
      const onError = (err: NodeJS.ErrnoException) => {
        reject(
          err.code === "EADDRINUSE" && port !== 0
            ? new CallbackPortInUseError(port)
            : new Error(`Failed to start callback server: ${err.message}`),
        );
      };
      server.once("error", onError);
      server.listen(port, "127.0.0.1", () => {
        server.off("error", onError);
        server.on("error", () => {});
        resolve({
          port: (server.address() as AddressInfo).port,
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
      "GitHits sign-in service URL",
    );
    const { response, text } = await this.oauthRequest(tokenEndpoint, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: body.toString(),
    });

    if (!response.ok) {
      const body = text;
      throw new TokenExchangeError(response.status, body);
    }

    const data = parseSignInResponse(text, TOKEN_RESPONSE_SCHEMA);
    return {
      accessToken: data.access_token,
      refreshToken: data.refresh_token,
      expiresIn: data.expires_in ?? 3600,
    };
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
      "GitHits sign-in service URL",
    );
    const { response, text } = await this.oauthRequest(tokenEndpoint, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: body.toString(),
    });

    if (!response.ok) {
      throw new TokenRefreshError(response.status, text);
    }

    const data = parseSignInResponse(text, REFRESH_TOKEN_RESPONSE_SCHEMA);
    return {
      accessToken: data.access_token,
      refreshToken: data.refresh_token,
      expiresIn: data.expires_in ?? 3600,
    };
  }

  private async oauthRequest(
    url: string,
    init: RequestInit,
  ): Promise<{ response: Response; text: string }> {
    try {
      return await fetchWithTimeout(
        url,
        init,
        { fetchFn: this.fetchFn, timeoutMs: this.fetchTimeoutMs },
        async (response) => {
          if (response.status === 429) {
            void response.body?.cancel().catch(() => undefined);
            throw new ApiRateLimitError(
              "Too many GitHits sign-in requests.",
              parseRetryAfterSeconds(
                response.headers.get("Retry-After"),
                Date.now(),
              ),
            );
          }
          if (!response.ok) return { response, text: await response.text() };
          // Do not silently replace invalid bytes in a credential before saving it.
          const bytes = await response.arrayBuffer();
          try {
            return {
              response,
              text: new TextDecoder("utf-8", { fatal: true }).decode(bytes),
            };
          } catch {
            throw incompleteResponse();
          }
        },
      );
    } catch (error) {
      if (error instanceof FetchTimeoutError) {
        throw new OAuthTimeoutError(error.timeoutMs, { cause: error });
      }
      if (error instanceof TypeError) throw new OAuthNetworkError();
      throw error;
    }
  }
}

/** Explain how to restore the default without echoing the configured URL. */
function discoveryBase(value: string): URL {
  const fix = "To use the default GitHits service, unset GITHITS_MCP_URL.";
  let url: URL;
  try {
    url = new URL(validateServiceUrl(value, "GITHITS_MCP_URL"));
  } catch (error) {
    if (!(error instanceof ServiceUrlConfigError)) throw error;
    const reason = URL.canParse(value)
      ? error.message
      : "Invalid GITHITS_MCP_URL: enter a full https:// URL.";
    throw new ServiceUrlConfigError(`${reason} ${fix}`);
  }
  if (url.username || url.password) {
    throw new ServiceUrlConfigError(
      `Invalid GITHITS_MCP_URL: remove the user name and password. ${fix}`,
    );
  }
  return url;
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

  return isRejectedOAuthClient(
    oauthError,
    error.oauthErrorDescription,
    error.body,
    error.message,
  )
    ? "invalid_client"
    : undefined;
}

function isRejectedOAuthClient(
  oauthError: string | undefined,
  ...descriptions: (string | undefined)[]
): boolean {
  if (oauthError === "invalid_grant") return false;
  const text = [oauthError, ...descriptions]
    .filter((part): part is string => typeof part === "string")
    .join(" ")
    .toLowerCase();

  return (
    oauthError === "invalid_client" ||
    text.includes("client not found") ||
    text.includes("client id not found") ||
    text.includes("client_id not found") ||
    text.includes("oauth client not found") ||
    text.includes("client does not match") ||
    text.includes("client authentication required") ||
    text.includes("invalid client credentials")
  );
}

/** A bad URL returned by discovery is a service failure, not a local setting. */
function discoveredUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new OAuthResponseError(
      "The GitHits sign-in service returned an invalid URL.",
    );
  }
  try {
    validateServiceUrl(value, "GitHits sign-in URL");
  } catch {
    throw new OAuthResponseError(
      "The GitHits sign-in service returned an insecure URL.",
    );
  }
  if (url.username || url.password) {
    throw new OAuthResponseError(
      "The GitHits sign-in service returned a URL with a user name or password.",
    );
  }
  return value;
}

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
  .pipe(z.number().positive())
  // The shared session file uses a four-digit year on both hosts.
  .refine(
    (seconds) => new Date(Date.now() + seconds * 1000).getUTCFullYear() <= 9999,
  );

// Both exchange and refresh must produce a usable HTTP header before saving.
const ACCESS_TOKEN_SCHEMA = z.string().regex(/^[\t -~]+$/);

const TOKEN_RESPONSE_SCHEMA = z.object({
  access_token: ACCESS_TOKEN_SCHEMA,
  refresh_token: z.string().min(1),
  expires_in: EXPIRES_IN_SCHEMA.optional(),
});

const REFRESH_TOKEN_RESPONSE_SCHEMA = z.object({
  access_token: ACCESS_TOKEN_SCHEMA,
  refresh_token: z.string().min(1).optional(),
  expires_in: EXPIRES_IN_SCHEMA.optional(),
});

/** Never surface a sign-in response body or validation details containing credentials. */
function parseSignInResponse<T>(text: string, schema: z.ZodType<T>): T {
  try {
    return schema.parse(JSON.parse(text));
  } catch {
    throw incompleteResponse();
  }
}

function incompleteResponse(): OAuthResponseError {
  return new OAuthResponseError(
    "The GitHits sign-in service returned an incomplete response.",
  );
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

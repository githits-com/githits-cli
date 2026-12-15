import {
  AuthenticationError,
  MissingSignInDetailsError,
  ServiceUrlConfigError,
  type TokenProvider,
} from "@githits/core-internal";
import { authEnvironmentReminder } from "../shared/auth-namespace.js";
import { withTelemetrySpan } from "../shared/telemetry.js";
import type { AuthDiagnosticsStore } from "./auth-diagnostics-storage.js";
import {
  type AuthService,
  classifyTerminalRefreshError,
  type RefreshTokenResponse,
  type TerminalRefreshFailureReason,
} from "./auth-service.js";
import type { TokenData } from "./auth-storage.js";
import {
  reportUnsavedSignIn,
  rethrowKeychainReadTimeout,
} from "./keyring-service.js";
import {
  type LockingAuthStorage,
  withAuthStorageLock,
} from "./locked-auth-storage.js";
import { AuthStoragePolicyError } from "./mode-aware-file-auth-storage.js";

/**
 * Ratio of token lifetime at which proactive refresh triggers.
 * At 0.9 (90%), a 1-hour token refreshes at ~54 minutes.
 */
const PROACTIVE_REFRESH_RATIO = 0.9;

/**
 * Dependencies needed by TokenManager.
 */
export interface TokenManagerDeps {
  /** Setup presents this warning alongside its own recovery steps. */
  onUnsavedRefresh?: (reason: string) => void;
  authService: AuthService;
  authStorage: LockingAuthStorage;
  mcpUrl: string;
  /** Token export reports exchange errors but handles missing credentials like status. */
  refreshFailureMode?: "throw" | "throw-exchange-errors" | "return-undefined";
  /**
   * Optional diagnostics breadcrumb store. When present, terminal refresh
   * failures that clear the token record why, so `doctor` can explain it later.
   */
  authDiagnostics?: AuthDiagnosticsStore;
}

interface RefreshResult {
  tokens: TokenData | undefined;
  refreshedViaEndpoint: boolean;
  invalidatedCurrentToken: boolean;
  /** False when the tokens came from an exchange and could not be stored. */
  saved: boolean;
}

/**
 * The sign-in a single-shot refresh ended with.
 */
export interface ExpiredTokenRefresh {
  tokens: TokenData;
  /**
   * Whether the store holds these tokens. False after an exchange whose save
   * failed: the tokens serve this process only, and the store still holds the
   * expired record.
   */
  saved: boolean;
}

/**
 * Determine whether a token should be refreshed.
 * Pure function extracted for testability.
 */
export function shouldRefreshToken(
  token: TokenData,
  ratio: number,
  now: Date,
): { expired: boolean; shouldRefresh: boolean } {
  if (!token.expiresAt) {
    return { expired: false, shouldRefresh: false };
  }

  const expiresAt = new Date(token.expiresAt).getTime();
  const nowMs = now.getTime();

  if (nowMs >= expiresAt) {
    return { expired: true, shouldRefresh: true };
  }

  // Proactive refresh: check if we're past the threshold
  const createdAt = new Date(token.createdAt).getTime();
  const lifetime = expiresAt - createdAt;

  // Defensive: if createdAt >= expiresAt (invalid data), skip proactive refresh
  if (lifetime <= 0) {
    return { expired: false, shouldRefresh: false };
  }

  const threshold = createdAt + lifetime * ratio;
  return { expired: false, shouldRefresh: nowMs >= threshold };
}

/**
 * Single-shot refresh of an expired token.
 * Delegates to a temporary TokenManager instance to avoid logic duplication.
 * Returns the resulting tokens and whether the store holds them, or undefined
 * for missing or rejected credentials. Status also suppresses exchange errors.
 * Callers use this result directly so a stalled read after refresh cannot fail them.
 */
export async function refreshExpiredToken(
  authService: AuthService,
  authStorage: LockingAuthStorage,
  mcpUrl: string,
  authDiagnostics: AuthDiagnosticsStore,
  refreshFailureMode:
    | "throw-exchange-errors"
    | "return-undefined" = "return-undefined",
): Promise<ExpiredTokenRefresh | undefined> {
  const manager = new TokenManager({
    authService,
    authStorage,
    mcpUrl,
    authDiagnostics,
    refreshFailureMode,
  });
  return manager.refreshExpired();
}

/**
 * Manages token lifecycle for long-running processes.
 * Handles proactive refresh, concurrent-request coalescing, and error recovery.
 */
export class TokenManager implements TokenProvider {
  private readonly authService: AuthService;
  private readonly authStorage: LockingAuthStorage;
  private readonly mcpUrl: string;
  private readonly refreshFailureMode: NonNullable<
    TokenManagerDeps["refreshFailureMode"]
  >;
  private readonly authDiagnostics?: AuthDiagnosticsStore;
  private cachedToken: TokenData | null = null;
  private softRefreshPromise: Promise<RefreshResult> | null = null;
  private forceRefreshPromise: Promise<RefreshResult> | null = null;
  private saveFailure?: string;
  private readonly onUnsavedRefresh: (reason: string) => void;

  constructor(deps: TokenManagerDeps) {
    this.onUnsavedRefresh = deps.onUnsavedRefresh ?? reportUnsavedSignIn;
    this.authService = deps.authService;
    this.authStorage = deps.authStorage;
    this.mcpUrl = deps.mcpUrl;
    this.refreshFailureMode = deps.refreshFailureMode ?? "throw";
    this.authDiagnostics = deps.authDiagnostics;
  }

  /** A refresh kept only in this process cannot sign in a new agent session. */
  async savedSignInStatus(): Promise<"authenticated" | "required" | "unsaved"> {
    const token = await this.resolveToken("status");
    if (this.saveFailure) return "unsaved";
    return token === undefined ? "required" : "authenticated";
  }

  async getToken(): Promise<string | undefined> {
    return this.resolveToken("request");
  }

  private async resolveToken(
    use: "status" | "request",
  ): Promise<string | undefined> {
    return withTelemetrySpan("token-manager.get-token", async () => {
      const activeForceRefresh = this.forceRefreshPromise;
      if (activeForceRefresh) {
        return (await activeForceRefresh).tokens?.accessToken;
      }

      // Join an active refresh before loading credentials from storage.
      // Its exchange may already have consumed the stored refresh token.
      if (!this.cachedToken && !this.softRefreshPromise) {
        const storedToken = await withTelemetrySpan(
          "token-manager.load-tokens",
          () => this.authStorage.loadTokens(this.mcpUrl),
        );
        const startedForceRefresh = this.forceRefreshPromise;
        if (startedForceRefresh) {
          return (await startedForceRefresh).tokens?.accessToken;
        }
        if (!this.softRefreshPromise) this.cachedToken ??= storedToken;
      }

      if (!this.softRefreshPromise) {
        const token = this.cachedToken;
        if (!token) return undefined;
        if (
          !shouldRefreshToken(token, PROACTIVE_REFRESH_RATIO, new Date())
            .shouldRefresh
        )
          return token.accessToken;
      }

      // Refresh may load a different session or invalidate the current one.
      // Use the current cache and recheck expiry after the attempt.
      let refresh: RefreshResult;
      try {
        refresh = await this.softRefresh();
      } catch (error) {
        rethrowKeychainReadTimeout(error);
        if (error instanceof AuthenticationError && error.source === "local")
          throw error;
        // An existing request may still use the bearer. Setup needs to
        // explain why the next session cannot refresh it.
        if (use === "status" && error instanceof ServiceUrlConfigError)
          throw error;
        // During terminal setup the next process needs a readable keychain.
        if (
          this.refreshFailureMode === "return-undefined" &&
          error instanceof AuthStoragePolicyError &&
          error.keychainSettingsPath
        )
          throw error;
        const bearer = this.validCachedBearer();
        if (bearer) return bearer;
        throw error;
      }

      return refresh.invalidatedCurrentToken
        ? undefined
        : this.validCachedBearer();
    });
  }

  private validCachedBearer(): string | undefined {
    const current = this.cachedToken;
    if (
      current &&
      !shouldRefreshToken(current, PROACTIVE_REFRESH_RATIO, new Date()).expired
    )
      return current.accessToken;
  }

  async forceRefresh(): Promise<string | undefined> {
    return withTelemetrySpan("token-manager.force-refresh", () =>
      this.refreshAfterAuthFailure(),
    );
  }

  private async softRefresh(): Promise<RefreshResult> {
    if (this.forceRefreshPromise) return this.forceRefreshPromise;
    if (this.softRefreshPromise) return this.softRefreshPromise;

    this.softRefreshPromise = this.executeRefresh();
    try {
      return await this.softRefreshPromise;
    } finally {
      this.softRefreshPromise = null;
    }
  }

  /**
   * Refresh at the token endpoint and say whether the result was stored.
   */
  async refreshExpired(): Promise<ExpiredTokenRefresh | undefined> {
    const { tokens, saved } = await this.forceEndpointRefresh();
    return tokens && { tokens, saved };
  }

  /** A proactive exchange may already have spent the stored refresh token. */
  async refreshSignIn(): Promise<{ saveFailure?: string } | undefined> {
    if (!this.saveFailure && !(await this.refreshExpired())) return undefined;
    return { saveFailure: this.saveFailure };
  }

  private async refreshAfterAuthFailure(): Promise<string | undefined> {
    const result = await this.forceEndpointRefresh();
    return result.tokens?.accessToken;
  }

  private async forceEndpointRefresh(): Promise<RefreshResult> {
    if (this.forceRefreshPromise) return this.forceRefreshPromise;

    this.forceRefreshPromise = (async () => {
      // A force refresh must not reuse a softer getToken refresh that may
      // return externally written credentials without hitting the token
      // endpoint, but later getToken calls should join this stricter work.
      const softResult = await this.softRefreshPromise?.catch(
        rethrowKeychainReadTimeout,
      );
      if (softResult?.tokens && softResult.refreshedViaEndpoint) {
        return softResult;
      }
      return this.executeRefresh();
    })();
    try {
      return await this.forceRefreshPromise;
    } finally {
      this.forceRefreshPromise = null;
    }
  }

  private async executeRefresh(): Promise<RefreshResult> {
    return withAuthStorageLock(this.authStorage, () =>
      withTelemetrySpan("token-manager.refresh", async () => {
        const candidate = await this.loadRefreshCandidate();
        if (!candidate) return refreshResult(undefined, false);
        if (candidate.externallyUpdated) {
          const { shouldRefresh } = shouldRefreshToken(
            candidate.tokens,
            PROACTIVE_REFRESH_RATIO,
            new Date(),
          );
          if (!shouldRefresh) return refreshResult(candidate.tokens, false);
        }
        const tokens = candidate.tokens;

        const client = await withTelemetrySpan(
          "token-manager.load-client",
          () => this.authStorage.loadClient(this.mcpUrl),
        );
        if (!client) {
          if (this.refreshFailureMode !== "throw") {
            return refreshResult(undefined, false);
          }
          throw new MissingSignInDetailsError(
            authEnvironmentReminder(this.mcpUrl),
          );
        }

        let response: RefreshTokenResponse;
        try {
          const metadata = await withTelemetrySpan(
            "token-manager.discover-endpoints",
            () => this.authService.discoverEndpoints(this.mcpUrl),
          );
          response = await withTelemetrySpan(
            "token-manager.refresh-access-token",
            () =>
              this.authService.refreshAccessToken({
                tokenEndpoint: metadata.tokenEndpoint,
                clientId: client.clientId,
                clientSecret: client.clientSecret,
                refreshToken: tokens.refreshToken,
              }),
          );
        } catch (error) {
          const terminalFailure = classifyTerminalRefreshError(error);
          if (terminalFailure) this.cachedToken = null;
          const reloadedToken = await this.loadExternallyUpdatedToken(tokens);
          if (reloadedToken) return refreshResult(reloadedToken, false);

          const isExpired = tokens.expiresAt
            ? new Date() >= new Date(tokens.expiresAt)
            : false;
          if (terminalFailure) {
            return this.clearTerminalRefreshFailure(tokens, terminalFailure);
          }

          if (candidate.externallyUpdated && !isExpired) {
            return refreshResult(tokens, false);
          }

          // Reload once more in case another writer landed after the first
          // post-failure check. Otherwise retain the expired candidate so the
          // next call retries without serving its access token.
          if (isExpired) {
            const currentStoredTokens =
              await this.loadExternallyUpdatedToken(tokens);
            if (currentStoredTokens) {
              return refreshResult(currentStoredTokens, false);
            }
          }
          if (error instanceof ServiceUrlConfigError) throw error;
          if (this.refreshFailureMode === "return-undefined") {
            return refreshResult(undefined, false);
          }
          throw error;
        }

        this.cachedToken = null;
        const newTokenData: TokenData = {
          accessToken: response.accessToken,
          refreshToken: response.refreshToken ?? tokens.refreshToken,
          expiresAt: new Date(
            Date.now() + response.expiresIn * 1000,
          ).toISOString(),
          // Refresh starts a new token lifetime window. Keeping the
          // original createdAt makes a freshly refreshed token look
          // permanently near expiry, which triggers immediate re-refresh.
          createdAt: new Date().toISOString(),
        };

        // The exchange consumed the previous refresh token, so the new tokens
        // are the only usable credential. Save them without reading the store
        // again: every supported writer waits for the auth lock held here, and
        // a failed or timed-out read must not discard them.
        const saved = await withTelemetrySpan("token-manager.save-tokens", () =>
          this.authStorage.saveTokens(this.mcpUrl, newTokenData),
        ).then(
          () => true,
          (error) => {
            this.reportFailedSave(error);
            return false;
          },
        );
        // Also after a failed save: the access token is valid, so it serves
        // this process until its next refresh. The save is not retried later,
        // because a delayed write could overwrite a newer sign-in.
        this.cachedToken = newTokenData;
        return refreshResult(newTokenData, true, false, saved);
      }),
    );
  }

  /**
   * The stored record still holds the refresh token the exchange consumed, so
   * the stored sign-in is lost. Say so once; the caller still gets its token.
   */
  private reportFailedSave(error: unknown): void {
    if (this.saveFailure) return;
    this.saveFailure =
      error instanceof AuthStoragePolicyError
        ? "the system keychain is unavailable"
        : "the sign-in file could not be written";
    this.onUnsavedRefresh(this.saveFailure);
  }

  private async clearTerminalRefreshFailure(
    failedTokens: TokenData,
    reason: TerminalRefreshFailureReason,
  ): Promise<RefreshResult> {
    const cleared = await withTelemetrySpan(
      "token-manager.clear-terminal-refresh-failure",
      () =>
        this.authStorage.clearActiveTokensIfUnchanged(
          this.mcpUrl,
          failedTokens,
        ),
      { reason: `terminal_${reason}` },
    );
    if (!cleared) {
      const latestToken = await withTelemetrySpan(
        "token-manager.reload-tokens",
        () => this.authStorage.loadTokens(this.mcpUrl),
      );
      this.cachedToken = latestToken;
      return refreshResult(latestToken ?? undefined, false, !latestToken);
    }

    this.cachedToken = null;
    await this.authDiagnostics?.recordClear(this.mcpUrl, `terminal_${reason}`);
    if (reason === "invalid_client") {
      await withTelemetrySpan(
        "token-manager.clear-invalid-client",
        () => this.authStorage.clearActiveClient(this.mcpUrl),
        { reason: "terminal_invalid_client" },
      ).catch(rethrowKeychainReadTimeout);
    }

    return refreshResult(undefined, false, true);
  }

  private async loadRefreshCandidate(): Promise<{
    tokens: TokenData;
    externallyUpdated: boolean;
  } | null> {
    const storedTokens = await withTelemetrySpan(
      "token-manager.load-tokens",
      () => this.authStorage.loadTokens(this.mcpUrl),
    );

    if (!this.cachedToken) {
      this.cachedToken = storedTokens;
      return storedTokens
        ? { tokens: storedTokens, externallyUpdated: false }
        : null;
    }

    if (!storedTokens) {
      this.cachedToken = null;
      return null;
    }

    if (!areSameTokenData(storedTokens, this.cachedToken)) {
      this.cachedToken = storedTokens;
      return { tokens: storedTokens, externallyUpdated: true };
    }

    return { tokens: this.cachedToken, externallyUpdated: false };
  }

  private async loadExternallyUpdatedToken(
    failedTokens: TokenData,
  ): Promise<TokenData | undefined> {
    const storedTokens = await withTelemetrySpan(
      "token-manager.reload-tokens",
      () => this.authStorage.loadTokens(this.mcpUrl),
    );
    if (!storedTokens) return undefined;
    if (areSameTokenData(storedTokens, failedTokens)) return undefined;

    this.cachedToken = storedTokens;
    return storedTokens;
  }
}

function areSameTokenData(a: TokenData, b: TokenData): boolean {
  return (
    a.accessToken === b.accessToken &&
    a.refreshToken === b.refreshToken &&
    a.expiresAt === b.expiresAt &&
    a.createdAt === b.createdAt
  );
}

function refreshResult(
  tokens: TokenData | undefined,
  refreshedViaEndpoint: boolean,
  invalidatedCurrentToken = false,
  saved = true,
): RefreshResult {
  return { tokens, refreshedViaEndpoint, invalidatedCurrentToken, saved };
}

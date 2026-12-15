import { describe, expect, it, mock, setSystemTime, spyOn } from "bun:test";
import {
  FetchTimeoutError,
  ServiceUrlConfigError,
} from "@githits/core-internal";
import { TokenRefreshError } from "./auth-service.js";
import type { TokenData } from "./auth-storage.js";
import {
  KeychainReadTimeoutError,
  keychainWaitNotice,
} from "./keyring-service.js";
import { AuthStoragePolicyError } from "./mode-aware-file-auth-storage.js";
import {
  createMockAuthService,
  createMockAuthStorage,
  createValidTokenData,
  defaultClientRegistration,
  defaultTokenResponse,
} from "./test-helpers.js";
import {
  refreshExpiredToken,
  shouldRefreshToken,
  TokenManager,
} from "./token-manager.js";

describe("shouldRefreshToken", () => {
  it("returns false/false when expiresAt is null", () => {
    const token = createValidTokenData({ expiresAt: null });
    const result = shouldRefreshToken(token, 0.9, new Date());
    expect(result).toEqual({ expired: false, shouldRefresh: false });
  });

  it("returns expired when now is past expiresAt", () => {
    const token = createValidTokenData({
      createdAt: "2025-01-01T00:00:00Z",
      expiresAt: "2025-01-01T01:00:00Z",
    });
    const now = new Date("2025-01-01T02:00:00Z");
    const result = shouldRefreshToken(token, 0.9, now);
    expect(result).toEqual({ expired: true, shouldRefresh: true });
  });

  it("returns false/false when token is fresh (before threshold)", () => {
    const token = createValidTokenData({
      createdAt: "2025-01-01T00:00:00Z",
      expiresAt: "2025-01-01T01:00:00Z",
    });
    // 30 minutes in = 50% of lifetime, well below 90% threshold
    const now = new Date("2025-01-01T00:30:00Z");
    const result = shouldRefreshToken(token, 0.9, now);
    expect(result).toEqual({ expired: false, shouldRefresh: false });
  });

  it("returns shouldRefresh when past 90% threshold", () => {
    const token = createValidTokenData({
      createdAt: "2025-01-01T00:00:00Z",
      expiresAt: "2025-01-01T01:00:00Z",
    });
    // 55 minutes in = ~91.7% of lifetime, past 90% threshold
    const now = new Date("2025-01-01T00:55:00Z");
    const result = shouldRefreshToken(token, 0.9, now);
    expect(result).toEqual({ expired: false, shouldRefresh: true });
  });

  it("returns false at exactly 89% of lifetime", () => {
    const token = createValidTokenData({
      createdAt: "2025-01-01T00:00:00Z",
      expiresAt: "2025-01-01T01:00:00Z",
    });
    // 53.4 minutes = 89%
    const now = new Date("2025-01-01T00:53:24Z");
    const result = shouldRefreshToken(token, 0.9, now);
    expect(result).toEqual({ expired: false, shouldRefresh: false });
  });

  it("handles invalid lifetime (createdAt >= expiresAt)", () => {
    const token = createValidTokenData({
      createdAt: "2025-01-01T02:00:00Z",
      expiresAt: "2025-01-01T01:00:00Z",
    });
    const now = new Date("2025-01-01T00:30:00Z");
    const result = shouldRefreshToken(token, 0.9, now);
    expect(result).toEqual({ expired: false, shouldRefresh: false });
  });
});

describe("refreshExpiredToken", () => {
  const diagnostics = { recordClear: async () => {}, load: async () => null };
  const MCP_URL = "https://mcp.githits.com";

  it("returns undefined when no tokens are stored", async () => {
    const authService = createMockAuthService();
    const authStorage = createMockAuthStorage();

    const result = await refreshExpiredToken(
      authService,
      authStorage,
      MCP_URL,
      diagnostics,
    );
    expect(result).toBeUndefined();
  });

  it("returns undefined when no client registration exists", async () => {
    const expiredToken = createValidTokenData({
      createdAt: new Date(Date.now() - 7200_000).toISOString(),
      expiresAt: new Date(Date.now() - 60_000).toISOString(),
    });
    const authService = createMockAuthService();
    const authStorage = createMockAuthStorage({
      loadTokens: mock(() => Promise.resolve(expiredToken)),
    });

    const result = await refreshExpiredToken(
      authService,
      authStorage,
      MCP_URL,
      diagnostics,
    );
    expect(result).toBeUndefined();
  });

  it("refreshes and saves new tokens on success", async () => {
    const expiredToken = createValidTokenData({
      createdAt: new Date(Date.now() - 7200_000).toISOString(),
      expiresAt: new Date(Date.now() - 60_000).toISOString(),
    });
    const authService = createMockAuthService();
    const authStorage = createMockAuthStorage({
      loadTokens: mock(() => Promise.resolve(expiredToken)),
      loadClient: mock(() => Promise.resolve(defaultClientRegistration)),
    });

    const result = await refreshExpiredToken(
      authService,
      authStorage,
      MCP_URL,
      diagnostics,
    );

    expect(result?.tokens.accessToken).toBe(defaultTokenResponse.accessToken);
    expect(result?.saved).toBe(true);
    expect(authStorage.saveTokens).toHaveBeenCalledTimes(1);
    expect(authService.discoverEndpoints).toHaveBeenCalledWith(MCP_URL);
    expect(authService.refreshAccessToken).toHaveBeenCalledTimes(1);
  });

  it("keeps existing refresh token when refresh response omits one", async () => {
    const expiredToken = createValidTokenData({
      createdAt: new Date(Date.now() - 7200_000).toISOString(),
      expiresAt: new Date(Date.now() - 60_000).toISOString(),
      refreshToken: "existing-refresh-token",
    });
    const authService = createMockAuthService({
      refreshAccessToken: mock(() =>
        Promise.resolve({
          accessToken: "new-access-token",
          expiresIn: 3600,
        }),
      ),
    });
    const authStorage = createMockAuthStorage({
      loadTokens: mock(() => Promise.resolve(expiredToken)),
      loadClient: mock(() => Promise.resolve(defaultClientRegistration)),
    });

    const result = await refreshExpiredToken(
      authService,
      authStorage,
      MCP_URL,
      diagnostics,
    );

    expect(result?.tokens.accessToken).toBe("new-access-token");
    expect(authStorage.saveTokens).toHaveBeenCalledTimes(1);
    expect(authStorage.saveTokens).toHaveBeenCalledWith(
      MCP_URL,
      expect.objectContaining({ refreshToken: "existing-refresh-token" }),
    );
  });

  it("returns the new tokens as unsaved when the save fails", async () => {
    const stderr = spyOn(console, "error").mockImplementation(() => {});
    const expiredToken = createValidTokenData({
      createdAt: new Date(Date.now() - 7200_000).toISOString(),
      expiresAt: new Date(Date.now() - 60_000).toISOString(),
    });
    const authStorage = createMockAuthStorage({
      loadTokens: mock(() => Promise.resolve(expiredToken)),
      loadClient: mock(() => Promise.resolve(defaultClientRegistration)),
      saveTokens: mock(() => Promise.reject(new Error("write denied"))),
    });

    try {
      const result = await refreshExpiredToken(
        createMockAuthService(),
        authStorage,
        MCP_URL,
        diagnostics,
      );

      expect(result?.tokens.accessToken).toBe(defaultTokenResponse.accessToken);
      expect(result?.saved).toBe(false);
    } finally {
      stderr.mockRestore();
    }
  });

  it("retains expired credentials on transient refresh failure", async () => {
    const expiredToken = createValidTokenData({
      createdAt: new Date(Date.now() - 7200_000).toISOString(),
      expiresAt: new Date(Date.now() - 60_000).toISOString(),
    });
    const authService = createMockAuthService({
      refreshAccessToken: mock(() =>
        Promise.reject(new Error("refresh failed")),
      ),
    });
    const authStorage = createMockAuthStorage({
      loadTokens: mock(() => Promise.resolve(expiredToken)),
      loadClient: mock(() => Promise.resolve(defaultClientRegistration)),
    });

    const result = await refreshExpiredToken(
      authService,
      authStorage,
      MCP_URL,
      diagnostics,
    );

    expect(result).toBeUndefined();
    expect(authStorage.clearActiveTokensIfUnchanged).not.toHaveBeenCalled();
  });
});

describe("TokenManager", () => {
  const MCP_URL = "https://mcp.githits.com";

  function createTokenManager(
    overrides: {
      authService?: ReturnType<typeof createMockAuthService>;
      authStorage?: ReturnType<typeof createMockAuthStorage>;
      refreshFailureMode?: "throw" | "return-undefined";
      authDiagnostics?: {
        recordClear: ReturnType<typeof mock>;
        load: ReturnType<typeof mock>;
      };
    } = {},
  ) {
    const authService = overrides.authService ?? createMockAuthService();
    const authStorage = overrides.authStorage ?? createMockAuthStorage();
    const authDiagnostics = overrides.authDiagnostics ?? {
      recordClear: mock(() => Promise.resolve()),
      load: mock(() => Promise.resolve(null)),
    };
    const manager = new TokenManager({
      authService,
      authStorage,
      mcpUrl: MCP_URL,
      ...(overrides.refreshFailureMode !== undefined
        ? { refreshFailureMode: overrides.refreshFailureMode }
        : {}),
      authDiagnostics,
    });
    return { manager, authService, authStorage, authDiagnostics };
  }

  describe("getToken", () => {
    it("returns undefined when no tokens are stored", async () => {
      const { manager } = createTokenManager();
      const result = await manager.getToken();
      expect(result).toBeUndefined();
    });

    it("returns cached token when not expired", async () => {
      const tokenData = createValidTokenData({
        expiresAt: new Date(Date.now() + 3600_000).toISOString(),
        createdAt: new Date(Date.now() - 60_000).toISOString(),
      });
      const { manager, authStorage } = createTokenManager({
        authStorage: createMockAuthStorage({
          loadTokens: mock(() => Promise.resolve(tokenData)),
        }),
      });

      const result = await manager.getToken();
      expect(result).toBe(tokenData.accessToken);
      // Second call should use cache, not load from storage again
      await manager.getToken();
      expect(authStorage.loadTokens).toHaveBeenCalledTimes(1);
    });

    it("returns token without refresh when expiresAt is null", async () => {
      const tokenData = createValidTokenData({ expiresAt: null });
      const { manager, authService } = createTokenManager({
        authStorage: createMockAuthStorage({
          loadTokens: mock(() => Promise.resolve(tokenData)),
        }),
      });

      const result = await manager.getToken();
      expect(result).toBe(tokenData.accessToken);
      expect(authService.refreshAccessToken).not.toHaveBeenCalled();
    });

    it("proactively refreshes when past 90% of lifetime", async () => {
      // Token created 58 minutes ago, expires in 2 minutes (past 90% threshold)
      const tokenData = createValidTokenData({
        createdAt: new Date(Date.now() - 58 * 60_000).toISOString(),
        expiresAt: new Date(Date.now() + 2 * 60_000).toISOString(),
      });
      const { manager, authService, authStorage } = createTokenManager({
        authService: createMockAuthService(),
        authStorage: createMockAuthStorage({
          loadTokens: mock(() => Promise.resolve(tokenData)),
          loadClient: mock(() => Promise.resolve(defaultClientRegistration)),
        }),
      });

      const result = await manager.getToken();
      expect(result).toBe(defaultTokenResponse.accessToken);
      expect(authService.refreshAccessToken).toHaveBeenCalledTimes(1);
      expect(authStorage.saveTokens).toHaveBeenCalledTimes(1);
    });

    it("explains a blocked proactive refresh to setup while requests can still use the bearer", async () => {
      const token = createValidTokenData({
        createdAt: new Date(Date.now() - 58 * 60_000).toISOString(),
        expiresAt: new Date(Date.now() + 2 * 60_000).toISOString(),
      });
      const failure = new ServiceUrlConfigError("Invalid HTTPS_PROXY");
      const { manager } = createTokenManager({
        authService: createMockAuthService({
          discoverEndpoints: mock(async () => {
            throw failure;
          }),
        }),
        authStorage: createMockAuthStorage({
          loadTokens: mock(async () => token),
          loadClient: mock(async () => defaultClientRegistration),
        }),
      });
      await expect(manager.savedSignInStatus()).rejects.toBe(failure);
      expect(await manager.getToken()).toBe(token.accessToken);
    });

    it("returns current token when proactive refresh fails", async () => {
      // Token created 58 minutes ago, expires in 2 minutes
      const tokenData = createValidTokenData({
        createdAt: new Date(Date.now() - 58 * 60_000).toISOString(),
        expiresAt: new Date(Date.now() + 2 * 60_000).toISOString(),
      });
      const { manager } = createTokenManager({
        authService: createMockAuthService({
          refreshAccessToken: mock(() =>
            Promise.reject(new Error("network error")),
          ),
        }),
        authStorage: createMockAuthStorage({
          loadTokens: mock(() => Promise.resolve(tokenData)),
          loadClient: mock(() => Promise.resolve(defaultClientRegistration)),
        }),
      });

      // Should return current (still-valid) token despite refresh failure
      const result = await manager.getToken();
      expect(result).toBe(tokenData.accessToken);

      // Subsequent call should also return the token (cache must not be cleared)
      const result2 = await manager.getToken();
      expect(result2).toBe(tokenData.accessToken);
    });

    it.each([
      "still valid",
      "already expired",
      "expires during refresh",
    ] as const)(
      "handles a proactive keychain timeout when the access token is %s",
      async (state) => {
        const now = new Date("2026-01-01T00:00:00.000Z");
        setSystemTime(now);
        try {
          const timeout = new KeychainReadTimeoutError();
          const tokenData = createValidTokenData({
            createdAt: new Date(now.getTime() - 58 * 60_000).toISOString(),
            expiresAt: new Date(
              now.getTime() + (state === "already expired" ? -1 : 2 * 60_000),
            ).toISOString(),
          });
          const { manager, authService } = createTokenManager({
            authService: createMockAuthService(),
            authStorage: createMockAuthStorage({
              loadTokens: mock(async () => tokenData),
              loadClient: mock(async () => {
                if (state === "expires during refresh")
                  setSystemTime(new Date(now.getTime() + 2 * 60_000));
                throw timeout;
              }),
            }),
          });
          await expect(manager.getToken()).rejects.toBe(timeout);
          expect(authService.refreshAccessToken).not.toHaveBeenCalled();
        } finally {
          setSystemTime();
        }
      },
    );

    it("gives every caller the new token when the save of a proactive rotation times out", async () => {
      const current = createValidTokenData({
        createdAt: new Date(Date.now() - 59 * 60_000).toISOString(),
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      });
      const timeout = new KeychainReadTimeoutError();
      const entered = Promise.withResolvers<void>();
      const settle = Promise.withResolvers<void>();
      const loadTokens = mock(async () => current);
      const saveTokens = mock(() => {
        entered.resolve();
        return settle.promise;
      });
      const { manager } = createTokenManager({
        authService: createMockAuthService(),
        authStorage: createMockAuthStorage({
          loadTokens,
          loadClient: mock(async () => defaultClientRegistration),
          saveTokens,
        }),
      });

      const stderr = spyOn(console, "error").mockImplementation(() => {});
      try {
        const first = manager.getToken();
        await entered.promise;
        const second = manager.getToken();
        await Promise.resolve();
        settle.reject(timeout);
        expect(await Promise.all([first, second])).toEqual([
          defaultTokenResponse.accessToken,
          defaultTokenResponse.accessToken,
        ]);
        expect(loadTokens).toHaveBeenCalledTimes(2);
        expect(saveTokens).toHaveBeenCalledTimes(1);
        expect(stderr).toHaveBeenCalledTimes(1);
      } finally {
        stderr.mockRestore();
      }
    });

    it("does not use a previous-session bearer when the refresh time reload fails", async () => {
      const current = createValidTokenData({
        createdAt: new Date(Date.now() - 59 * 60_000).toISOString(),
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      });
      const timeout = new KeychainReadTimeoutError();
      const loadTokens = mock(async (): Promise<TokenData> => {
        throw timeout;
      }).mockResolvedValueOnce(current);
      const { manager, authService } = createTokenManager({
        authStorage: createMockAuthStorage({ loadTokens }),
      });

      await expect(manager.getToken()).rejects.toBe(timeout);
      expect(authService.refreshAccessToken).not.toHaveBeenCalled();
    });

    it("surfaces the replacement session registration deadline before refresh", async () => {
      const current = createValidTokenData({
        createdAt: new Date(Date.now() - 58 * 60_000).toISOString(),
        expiresAt: new Date(Date.now() + 2 * 60_000).toISOString(),
      });
      const replacement = { ...current, accessToken: "fixture-new-account" };
      const timeout = new KeychainReadTimeoutError();
      const { manager } = createTokenManager({
        authStorage: createMockAuthStorage({
          loadTokens: mock(async () => replacement).mockResolvedValueOnce(
            current,
          ),
          loadClient: mock(async () => {
            throw timeout;
          }),
        }),
      });
      await expect(manager.getToken()).rejects.toBe(timeout);
    });

    it("surfaces missing client registration during proactive refresh", async () => {
      const current = createValidTokenData({
        createdAt: new Date(Date.now() - 59 * 60_000).toISOString(),
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      });
      const { manager, authService } = createTokenManager({
        authStorage: createMockAuthStorage({
          loadTokens: mock(async () => current),
        }),
      });

      await expect(manager.getToken()).rejects.toThrow(
        "saved sign-in details are missing",
      );
      expect(authService.refreshAccessToken).not.toHaveBeenCalled();
    });

    it("does not return an expired replacement bearer after refresh fails", async () => {
      const current = createValidTokenData({
        createdAt: new Date(Date.now() - 59 * 60_000).toISOString(),
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      });
      const replacement = {
        ...current,
        accessToken: "fixture-expired-replacement",
        expiresAt: new Date(Date.now() - 60_000).toISOString(),
      };
      const { manager } = createTokenManager({
        authService: createMockAuthService({
          refreshAccessToken: mock(async () => {
            throw new TokenRefreshError(503, "{}");
          }),
        }),
        authStorage: createMockAuthStorage({
          loadTokens: mock(async (): Promise<TokenData> => replacement)
            .mockResolvedValueOnce(current)
            .mockResolvedValueOnce(current),
          loadClient: mock(async () => defaultClientRegistration),
        }),
      });

      await expect(manager.getToken()).resolves.toBeUndefined();
    });

    it("does not revive a rejected session on a later call with a keychain deadline", async () => {
      const current = createValidTokenData({
        createdAt: new Date(Date.now() - 59 * 60_000).toISOString(),
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      });
      const timeout = new KeychainReadTimeoutError();
      const loadTokens = mock(async () => current)
        .mockResolvedValueOnce(current)
        .mockResolvedValueOnce(current)
        .mockRejectedValueOnce(timeout);
      const loadClient = mock(
        async (): Promise<typeof defaultClientRegistration> => {
          throw timeout;
        },
      ).mockResolvedValueOnce(defaultClientRegistration);
      const refreshAccessToken = mock(async () => {
        throw new TokenRefreshError(400, '{"error":"invalid_client"}');
      });
      const { manager } = createTokenManager({
        authService: createMockAuthService({ refreshAccessToken }),
        authStorage: createMockAuthStorage({ loadTokens, loadClient }),
      });

      await expect(manager.getToken()).rejects.toBe(timeout);
      await expect(manager.getToken()).rejects.toBe(timeout);
      expect(refreshAccessToken).toHaveBeenCalledTimes(1);
    });

    it("surfaces a cleanup timeout after proactive OAuth rejection", async () => {
      const current = createValidTokenData({
        createdAt: new Date(Date.now() - 58 * 60_000).toISOString(),
        expiresAt: new Date(Date.now() + 2 * 60_000).toISOString(),
      });
      const timeout = new KeychainReadTimeoutError();
      const { manager, authDiagnostics } = createTokenManager({
        authService: createMockAuthService({
          refreshAccessToken: mock(async () => {
            throw new TokenRefreshError(400, '{"error":"invalid_client"}');
          }),
        }),
        authStorage: createMockAuthStorage({
          loadTokens: mock(async () => current),
          loadClient: mock(async () => defaultClientRegistration),
          clearActiveTokensIfUnchanged: mock(async () => true),
          clearActiveClient: mock(async () => {
            throw timeout;
          }),
        }),
      });
      await expect(manager.getToken()).rejects.toBe(timeout);
      expect(authDiagnostics.recordClear).toHaveBeenCalledWith(
        MCP_URL,
        "terminal_invalid_client",
      );
    });

    it("returns the current token when non-throwing proactive refresh fails", async () => {
      const tokenData = createValidTokenData({
        createdAt: new Date(Date.now() - 58 * 60_000).toISOString(),
        expiresAt: new Date(Date.now() + 2 * 60_000).toISOString(),
      });
      const { manager, authStorage } = createTokenManager({
        authService: createMockAuthService({
          refreshAccessToken: mock(() =>
            Promise.reject(new Error("network unavailable")),
          ),
        }),
        authStorage: createMockAuthStorage({
          loadTokens: mock(() => Promise.resolve(tokenData)),
          loadClient: mock(() => Promise.resolve(defaultClientRegistration)),
        }),
        refreshFailureMode: "return-undefined",
      });

      expect(await manager.getToken()).toBe(tokenData.accessToken);
      expect(authStorage.clearActiveTokensIfUnchanged).not.toHaveBeenCalled();
    });

    it("clears token immediately when proactive refresh reports token reuse", async () => {
      const tokenData = createValidTokenData({
        createdAt: new Date(Date.now() - 58 * 60_000).toISOString(),
        expiresAt: new Date(Date.now() + 2 * 60_000).toISOString(),
      });
      const { manager, authStorage } = createTokenManager({
        authService: createMockAuthService({
          refreshAccessToken: mock(() =>
            Promise.reject(
              new TokenRefreshError(
                400,
                JSON.stringify({
                  error: "invalid_grant",
                  error_description: "Invalid Refresh Token: Already Used",
                }),
              ),
            ),
          ),
        }),
        authStorage: createMockAuthStorage({
          loadTokens: mock(() => Promise.resolve(tokenData)),
          loadClient: mock(() => Promise.resolve(defaultClientRegistration)),
        }),
      });

      const result = await manager.getToken();

      expect(result).toBeUndefined();
      expect(authStorage.clearActiveTokensIfUnchanged).toHaveBeenCalledWith(
        MCP_URL,
        tokenData,
      );
      expect(authStorage.clearActiveClient).not.toHaveBeenCalled();
    });

    it.each(["getToken", "forceRefresh"] as const)(
      "%s clears a rejected grant without retrying it on the next call",
      async (method) => {
        const rejectedToken = createValidTokenData({
          createdAt: new Date(Date.now() - 58 * 60_000).toISOString(),
          expiresAt: new Date(Date.now() + 2 * 60_000).toISOString(),
        });
        let storedToken: TokenData | null = rejectedToken;
        const { manager, authService, authStorage, authDiagnostics } =
          createTokenManager({
            authService: createMockAuthService({
              refreshAccessToken: mock(() =>
                Promise.reject(
                  new TokenRefreshError(
                    400,
                    JSON.stringify(
                      method === "getToken"
                        ? { error: "invalid_grant" }
                        : {
                            code: 400,
                            error_code: "refresh_token_already_used",
                            msg: "Refresh rejected",
                          },
                    ),
                  ),
                ),
              ),
            }),
            authStorage: createMockAuthStorage({
              loadTokens: mock(() => Promise.resolve(storedToken)),
              loadClient: mock(() =>
                Promise.resolve(defaultClientRegistration),
              ),
              clearActiveTokensIfUnchanged: mock(
                async (_url: string, expected: TokenData): Promise<boolean> => {
                  if (storedToken !== expected) return false;
                  storedToken = null;
                  return true;
                },
              ),
            }),
          });

        expect(await manager[method]()).toBeUndefined();
        expect(await manager.getToken()).toBeUndefined();
        expect(authService.refreshAccessToken).toHaveBeenCalledTimes(1);
        expect(storedToken).toBeNull();
        expect(authStorage.clearActiveTokensIfUnchanged).toHaveBeenCalledWith(
          MCP_URL,
          rejectedToken,
        );
        expect(authStorage.clearActiveClient).not.toHaveBeenCalled();
        expect(authStorage.clearTokens).not.toHaveBeenCalled();
        expect(authStorage.clearTokensIfUnchanged).not.toHaveBeenCalled();
        expect(authDiagnostics.recordClear).toHaveBeenCalledWith(
          MCP_URL,
          "terminal_invalid_refresh_token",
        );
      },
    );

    it.each(["before reload", "during conditional clear"] as const)(
      "preserves replacement credentials written %s after grant rejection",
      async (timing) => {
        const rejectedToken = createValidTokenData({
          createdAt: new Date(Date.now() - 7200_000).toISOString(),
          expiresAt: new Date(Date.now() - 60_000).toISOString(),
        });
        const replacement = createValidTokenData({
          accessToken: "replacement-access",
          refreshToken: "replacement-refresh",
          createdAt: new Date().toISOString(),
          expiresAt: new Date(Date.now() + 3600_000).toISOString(),
        });
        let storedToken = rejectedToken;
        const { manager, authStorage, authDiagnostics } = createTokenManager({
          authService: createMockAuthService({
            refreshAccessToken: mock(async () => {
              if (timing === "before reload") storedToken = replacement;
              throw new TokenRefreshError(
                400,
                JSON.stringify(
                  timing === "before reload"
                    ? {
                        code: 400,
                        error_code: "refresh_token_not_found",
                        msg: "Refresh rejected",
                      }
                    : { code: "session_expired", message: "Refresh rejected" },
                ),
              );
            }),
          }),
          authStorage: createMockAuthStorage({
            loadTokens: mock(() => Promise.resolve(storedToken)),
            loadClient: mock(() => Promise.resolve(defaultClientRegistration)),
            clearActiveTokensIfUnchanged: mock(async () => {
              storedToken = replacement;
              return false;
            }),
          }),
        });

        expect(await manager.getToken()).toBe(replacement.accessToken);
        expect(storedToken).toBe(replacement);
        expect(authStorage.clearActiveTokensIfUnchanged).toHaveBeenCalledTimes(
          timing === "before reload" ? 0 : 1,
        );
        if (timing === "during conditional clear") {
          expect(authStorage.clearActiveTokensIfUnchanged).toHaveBeenCalledWith(
            MCP_URL,
            rejectedToken,
          );
        }
        expect(authStorage.clearActiveClient).not.toHaveBeenCalled();
        expect(authDiagnostics.recordClear).not.toHaveBeenCalled();
      },
    );

    it("records a diagnostics breadcrumb when refresh-token reuse clears the token", async () => {
      const tokenData = createValidTokenData({
        createdAt: new Date(Date.now() - 58 * 60_000).toISOString(),
        expiresAt: new Date(Date.now() + 2 * 60_000).toISOString(),
      });
      const { manager, authDiagnostics } = createTokenManager({
        authService: createMockAuthService({
          refreshAccessToken: mock(() =>
            Promise.reject(
              new TokenRefreshError(
                400,
                JSON.stringify({
                  error: "invalid_grant",
                  error_description: "Invalid Refresh Token: Already Used",
                }),
              ),
            ),
          ),
        }),
        authStorage: createMockAuthStorage({
          loadTokens: mock(() => Promise.resolve(tokenData)),
          loadClient: mock(() => Promise.resolve(defaultClientRegistration)),
        }),
      });

      await manager.getToken();

      expect(authDiagnostics.recordClear).toHaveBeenCalledWith(
        MCP_URL,
        "terminal_invalid_refresh_token",
      );
    });

    it("records a diagnostics breadcrumb when an invalid client clears the token", async () => {
      const tokenData = createValidTokenData({
        createdAt: new Date(Date.now() - 58 * 60_000).toISOString(),
        expiresAt: new Date(Date.now() + 2 * 60_000).toISOString(),
      });
      const { manager, authDiagnostics } = createTokenManager({
        authService: createMockAuthService({
          refreshAccessToken: mock(() =>
            Promise.reject(
              new TokenRefreshError(
                400,
                JSON.stringify({
                  error: "invalid_client",
                  error_description: "OAuth client not found",
                }),
              ),
            ),
          ),
        }),
        authStorage: createMockAuthStorage({
          loadTokens: mock(() => Promise.resolve(tokenData)),
          loadClient: mock(() => Promise.resolve(defaultClientRegistration)),
        }),
      });

      await manager.getToken();

      expect(authDiagnostics.recordClear).toHaveBeenCalledWith(
        MCP_URL,
        "terminal_invalid_client",
      );
    });

    it("clears client registration when proactive refresh reports invalid client", async () => {
      const tokenData = createValidTokenData({
        createdAt: new Date(Date.now() - 58 * 60_000).toISOString(),
        expiresAt: new Date(Date.now() + 2 * 60_000).toISOString(),
      });
      const { manager, authStorage } = createTokenManager({
        authService: createMockAuthService({
          refreshAccessToken: mock(() =>
            Promise.reject(
              new TokenRefreshError(
                400,
                JSON.stringify({
                  error: "invalid_client",
                  error_description: "OAuth client not found",
                }),
              ),
            ),
          ),
        }),
        authStorage: createMockAuthStorage({
          loadTokens: mock(() => Promise.resolve(tokenData)),
          loadClient: mock(() => Promise.resolve(defaultClientRegistration)),
        }),
      });

      const result = await manager.getToken();

      expect(result).toBeUndefined();
      expect(authStorage.clearActiveTokensIfUnchanged).toHaveBeenCalledWith(
        MCP_URL,
        tokenData,
      );
      expect(authStorage.clearActiveClient).toHaveBeenCalledWith(MCP_URL);
      // Automatic cleanup must never use the clear-everything variants, which
      // would wipe credentials in the inactive storage backend.
      expect(authStorage.clearTokensIfUnchanged).not.toHaveBeenCalled();
      expect(authStorage.clearTokens).not.toHaveBeenCalled();
      expect(authStorage.clearClient).not.toHaveBeenCalled();
      expect(authStorage.clearAuthSession).not.toHaveBeenCalled();
    });

    it("returns current token when proactive endpoint discovery times out", async () => {
      const tokenData = createValidTokenData({
        createdAt: new Date(Date.now() - 58 * 60_000).toISOString(),
        expiresAt: new Date(Date.now() + 2 * 60_000).toISOString(),
      });
      const authService = createMockAuthService({
        discoverEndpoints: mock(() => Promise.reject(new FetchTimeoutError(1))),
      });
      const { manager, authStorage } = createTokenManager({
        authService,
        authStorage: createMockAuthStorage({
          loadTokens: mock(() => Promise.resolve(tokenData)),
          loadClient: mock(() => Promise.resolve(defaultClientRegistration)),
        }),
      });

      const result = await manager.getToken();

      expect(result).toBe(tokenData.accessToken);
      expect(authService.discoverEndpoints).toHaveBeenCalledWith(MCP_URL);
      expect(authStorage.clearActiveTokensIfUnchanged).not.toHaveBeenCalled();
    });

    it("retries and rotates retained credentials after a transient refresh failure", async () => {
      const tokenData = createValidTokenData({
        createdAt: new Date(Date.now() - 7200_000).toISOString(),
        expiresAt: new Date(Date.now() - 60_000).toISOString(),
        refreshToken: "initial-refresh-token",
      });
      let storedToken: TokenData | null = tokenData;
      let refreshCalls = 0;
      const refreshAccessToken = mock(async () => {
        refreshCalls++;
        if (refreshCalls === 1) throw new Error("network unavailable");
        return {
          accessToken: "rotated-access-token",
          refreshToken: "rotated-refresh-token",
          expiresIn: 3600,
        };
      });
      const authStorage = createMockAuthStorage({
        loadTokens: mock(() => Promise.resolve(storedToken)),
        loadClient: mock(() => Promise.resolve(defaultClientRegistration)),
        saveTokens: mock((_baseUrl: string, data: TokenData) => {
          storedToken = data;
          return Promise.resolve();
        }),
      });
      const { manager } = createTokenManager({
        authService: createMockAuthService({ refreshAccessToken }),
        authStorage,
      });

      await expect(manager.savedSignInStatus()).rejects.toThrow(
        "network unavailable",
      );
      expect(storedToken).toEqual(tokenData);
      expect(authStorage.clearActiveTokensIfUnchanged).not.toHaveBeenCalled();

      expect(await manager.getToken()).toBe("rotated-access-token");
      expect(refreshAccessToken).toHaveBeenCalledTimes(2);
      expect(authStorage.saveTokens).toHaveBeenCalledWith(
        MCP_URL,
        expect.objectContaining({
          accessToken: "rotated-access-token",
          refreshToken: "rotated-refresh-token",
        }),
      );
      expect(storedToken?.refreshToken).toBe("rotated-refresh-token");
    });

    it("returns undefined and retains expired credentials in non-throwing mode", async () => {
      const tokenData = createValidTokenData({
        createdAt: new Date(Date.now() - 7200_000).toISOString(),
        expiresAt: new Date(Date.now() - 60_000).toISOString(),
      });
      const { manager, authStorage } = createTokenManager({
        authService: createMockAuthService({
          refreshAccessToken: mock(() =>
            Promise.reject(new Error("network unavailable")),
          ),
        }),
        authStorage: createMockAuthStorage({
          loadTokens: mock(() => Promise.resolve(tokenData)),
          loadClient: mock(() => Promise.resolve(defaultClientRegistration)),
        }),
        refreshFailureMode: "return-undefined",
      });

      expect(await manager.getToken()).toBeUndefined();
      expect(authStorage.clearActiveTokensIfUnchanged).not.toHaveBeenCalled();
      expect(authStorage.clearActiveClient).not.toHaveBeenCalled();
    });

    it("refreshes expired credentials in non-throwing mode", async () => {
      const tokenData = createValidTokenData({
        createdAt: new Date(Date.now() - 7200_000).toISOString(),
        expiresAt: new Date(Date.now() - 60_000).toISOString(),
      });
      const { manager, authService, authStorage } = createTokenManager({
        authStorage: createMockAuthStorage({
          loadTokens: mock(() => Promise.resolve(tokenData)),
          loadClient: mock(() => Promise.resolve(defaultClientRegistration)),
        }),
        refreshFailureMode: "return-undefined",
      });

      expect(await manager.getToken()).toBe(defaultTokenResponse.accessToken);
      expect(authService.refreshAccessToken).toHaveBeenCalledTimes(1);
      expect(authStorage.saveTokens).toHaveBeenCalledTimes(1);
    });

    it("retains expired credentials when forced refresh times out", async () => {
      const tokenData = createValidTokenData({
        createdAt: new Date(Date.now() - 7200_000).toISOString(),
        expiresAt: new Date(Date.now() - 60_000).toISOString(),
      });
      const { manager, authStorage } = createTokenManager({
        authService: createMockAuthService({
          refreshAccessToken: mock(() =>
            Promise.reject(new FetchTimeoutError(1)),
          ),
        }),
        authStorage: createMockAuthStorage({
          loadTokens: mock(() => Promise.resolve(tokenData)),
          loadClient: mock(() => Promise.resolve(defaultClientRegistration)),
        }),
      });

      await expect(manager.forceRefresh()).rejects.toThrow(FetchTimeoutError);
      expect(authStorage.clearActiveTokensIfUnchanged).not.toHaveBeenCalled();
    });

    it.each(["invalid_client", "invalid_grant"])(
      "retains expired credentials on HTTP 503 with %s",
      async (oauthError) => {
        const tokenData = createValidTokenData({
          createdAt: new Date(Date.now() - 7200_000).toISOString(),
          expiresAt: new Date(Date.now() - 60_000).toISOString(),
        });
        const { manager, authStorage } = createTokenManager({
          authService: createMockAuthService({
            refreshAccessToken: mock(() =>
              Promise.reject(
                new TokenRefreshError(
                  503,
                  JSON.stringify({
                    error: oauthError,
                    error_description: "OAuth client not found",
                  }),
                ),
              ),
            ),
          }),
          authStorage: createMockAuthStorage({
            loadTokens: mock(() => Promise.resolve(tokenData)),
            loadClient: mock(() => Promise.resolve(defaultClientRegistration)),
          }),
        });

        await expect(manager.getToken()).rejects.toThrow(TokenRefreshError);
        expect(authStorage.clearActiveTokensIfUnchanged).not.toHaveBeenCalled();
        expect(authStorage.clearActiveClient).not.toHaveBeenCalled();
      },
    );

    it("coalesces concurrent refresh requests", async () => {
      const tokenData = createValidTokenData({
        createdAt: new Date(Date.now() - 7200_000).toISOString(),
        expiresAt: new Date(Date.now() - 60_000).toISOString(),
      });
      const refreshMock = mock(() => Promise.resolve(defaultTokenResponse));
      const { manager } = createTokenManager({
        authService: createMockAuthService({
          refreshAccessToken: refreshMock,
        }),
        authStorage: createMockAuthStorage({
          loadTokens: mock(() => Promise.resolve(tokenData)),
          loadClient: mock(() => Promise.resolve(defaultClientRegistration)),
        }),
      });

      // Fire two getToken calls concurrently
      const [result1, result2] = await Promise.all([
        manager.getToken(),
        manager.getToken(),
      ]);

      expect(result1).toBe(defaultTokenResponse.accessToken);
      expect(result2).toBe(defaultTokenResponse.accessToken);
      // Should have only called refresh once despite two concurrent requests
      expect(refreshMock).toHaveBeenCalledTimes(1);
    });

    it("reports when stored tokens cannot be refreshed because the client registration is missing", async () => {
      const tokenData = createValidTokenData({
        createdAt: new Date(Date.now() - 7200_000).toISOString(),
        expiresAt: new Date(Date.now() - 60_000).toISOString(),
      });
      const { manager } = createTokenManager({
        authStorage: createMockAuthStorage({
          loadTokens: mock(() => Promise.resolve(tokenData)),
          // loadClient returns null by default
        }),
      });

      await expect(manager.savedSignInStatus()).rejects.toThrow(
        "saved sign-in details are missing or unreadable",
      );
    });

    it("returns undefined when the refresh client registration is missing in non-throwing mode", async () => {
      const tokenData = createValidTokenData({
        createdAt: new Date(Date.now() - 7200_000).toISOString(),
        expiresAt: new Date(Date.now() - 60_000).toISOString(),
      });
      const { manager, authStorage, authService } = createTokenManager({
        authStorage: createMockAuthStorage({
          loadTokens: mock(() => Promise.resolve(tokenData)),
        }),
        refreshFailureMode: "return-undefined",
      });

      expect(await manager.getToken()).toBeUndefined();
      expect(authService.discoverEndpoints).not.toHaveBeenCalled();
      expect(authStorage.clearActiveTokensIfUnchanged).not.toHaveBeenCalled();
    });
  });

  describe("forceRefresh", () => {
    it("refreshes even when token is not expired", async () => {
      const tokenData = createValidTokenData({
        createdAt: new Date(Date.now() - 60_000).toISOString(),
        expiresAt: new Date(Date.now() + 3600_000).toISOString(),
      });
      const { manager, authService } = createTokenManager({
        authService: createMockAuthService(),
        authStorage: createMockAuthStorage({
          loadTokens: mock(() => Promise.resolve(tokenData)),
          loadClient: mock(() => Promise.resolve(defaultClientRegistration)),
        }),
      });

      // First call to populate cache
      await manager.getToken();

      const result = await manager.forceRefresh();
      expect(result).toBe(defaultTokenResponse.accessToken);
      expect(authService.refreshAccessToken).toHaveBeenCalledTimes(1);
    });

    it("propagates a forced refresh failure while retaining a valid token", async () => {
      const tokenData = createValidTokenData({
        createdAt: new Date(Date.now() - 60_000).toISOString(),
        expiresAt: new Date(Date.now() + 3600_000).toISOString(),
      });
      const { manager, authStorage } = createTokenManager({
        authService: createMockAuthService({
          refreshAccessToken: mock(() =>
            Promise.reject(new Error("refresh failed")),
          ),
        }),
        authStorage: createMockAuthStorage({
          loadTokens: mock(() => Promise.resolve(tokenData)),
          loadClient: mock(() => Promise.resolve(defaultClientRegistration)),
        }),
      });

      // Populate cache
      await manager.getToken();

      await expect(manager.forceRefresh()).rejects.toThrow("refresh failed");
      // Should NOT clear tokens since the token is still valid (not expired)
      expect(authStorage.clearActiveTokensIfUnchanged).not.toHaveBeenCalled();
    });

    it("clears expired tokens on terminal refresh-token failure", async () => {
      const tokenData = createValidTokenData({
        createdAt: new Date(Date.now() - 7200_000).toISOString(),
        expiresAt: new Date(Date.now() - 60_000).toISOString(),
      });
      const { manager, authStorage } = createTokenManager({
        authService: createMockAuthService({
          refreshAccessToken: mock(() =>
            Promise.reject(
              new TokenRefreshError(
                400,
                JSON.stringify({
                  error: "invalid_grant",
                  error_description: "Invalid Refresh Token: Already Used",
                }),
              ),
            ),
          ),
        }),
        authStorage: createMockAuthStorage({
          loadTokens: mock(() => Promise.resolve(tokenData)),
          loadClient: mock(() => Promise.resolve(defaultClientRegistration)),
        }),
      });

      const result = await manager.getToken();
      expect(result).toBeUndefined();
      expect(authStorage.clearActiveTokensIfUnchanged).toHaveBeenCalledWith(
        MCP_URL,
        tokenData,
      );
    });

    it("forceRefresh falls back to fresh external tokens when refreshing them fails", async () => {
      const staleToken = createValidTokenData({
        accessToken: "stale-access-token",
        refreshToken: "stale-refresh-token",
        createdAt: new Date(Date.now() - 7200_000).toISOString(),
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      });
      const freshToken = createValidTokenData({
        accessToken: "fresh-access-token",
        refreshToken: "fresh-refresh-token",
        createdAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 3600_000).toISOString(),
      });
      const loadTokens = mock<() => Promise<TokenData | null>>(() =>
        Promise.resolve(staleToken),
      );
      const authStorage = createMockAuthStorage({
        loadTokens,
        loadClient: mock(() => Promise.resolve(defaultClientRegistration)),
      });
      const manager = new TokenManager({
        authService: createMockAuthService({
          refreshAccessToken: mock(() => Promise.reject(new Error("stale"))),
        }),
        authStorage,
        mcpUrl: MCP_URL,
      });

      expect(await manager.getToken()).toBe("stale-access-token");
      loadTokens.mockImplementation(() => Promise.resolve(freshToken));

      const result = await manager.forceRefresh();

      expect(result).toBe("fresh-access-token");
      expect(authStorage.clearActiveTokensIfUnchanged).not.toHaveBeenCalled();
    });

    it("uses externally refreshed tokens on later getToken calls", async () => {
      const staleToken = createValidTokenData({
        accessToken: "stale-access-token",
        refreshToken: "stale-refresh-token",
        createdAt: new Date(Date.now() - 7200_000).toISOString(),
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      });
      const freshToken = createValidTokenData({
        accessToken: "fresh-access-token",
        refreshToken: "fresh-refresh-token",
        createdAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 3600_000).toISOString(),
      });
      const loadTokens = mock<() => Promise<TokenData | null>>(() =>
        Promise.resolve(staleToken),
      );
      const refreshAccessToken = mock(() => Promise.reject(new Error("stale")));
      const authStorage = createMockAuthStorage({
        loadTokens,
        loadClient: mock(() => Promise.resolve(defaultClientRegistration)),
      });
      const manager = new TokenManager({
        authService: createMockAuthService({ refreshAccessToken }),
        authStorage,
        mcpUrl: MCP_URL,
      });

      expect(await manager.getToken()).toBe("stale-access-token");
      expect(refreshAccessToken).toHaveBeenCalledTimes(1);
      loadTokens.mockImplementation(() => Promise.resolve(freshToken));
      const recovered = await manager.forceRefresh();
      expect(refreshAccessToken).toHaveBeenCalledTimes(1);
      const next = await manager.getToken();

      expect(recovered).toBe("fresh-access-token");
      expect(next).toBe("fresh-access-token");
      expect(refreshAccessToken).toHaveBeenCalledTimes(1);
    });

    it("refreshes externally updated tokens that are already expired", async () => {
      const cachedToken = createValidTokenData({
        accessToken: "cached-access-token",
        refreshToken: "cached-refresh-token",
        createdAt: new Date(Date.now() - 60_000).toISOString(),
        expiresAt: new Date(Date.now() + 3600_000).toISOString(),
      });
      const expiredExternalToken = createValidTokenData({
        accessToken: "expired-external-access-token",
        refreshToken: "expired-external-refresh-token",
        createdAt: new Date(Date.now() - 7200_000).toISOString(),
        expiresAt: new Date(Date.now() - 60_000).toISOString(),
      });
      const loadTokens = mock<() => Promise<TokenData | null>>(() =>
        Promise.resolve(cachedToken),
      );
      const refreshAccessToken = mock(() =>
        Promise.resolve({
          accessToken: "refreshed-external-access-token",
          refreshToken: "refreshed-external-refresh-token",
          expiresIn: 3600,
        }),
      );
      const authStorage = createMockAuthStorage({
        loadTokens,
        loadClient: mock(() => Promise.resolve(defaultClientRegistration)),
      });
      const manager = new TokenManager({
        authService: createMockAuthService({ refreshAccessToken }),
        authStorage,
        mcpUrl: MCP_URL,
      });

      expect(await manager.getToken()).toBe("cached-access-token");
      loadTokens.mockImplementation(() =>
        Promise.resolve(expiredExternalToken),
      );

      const result = await manager.forceRefresh();

      expect(result).toBe("refreshed-external-access-token");
      expect(refreshAccessToken).toHaveBeenCalledWith(
        expect.objectContaining({
          refreshToken: "expired-external-refresh-token",
        }),
      );
    });

    it("reuses an in-flight endpoint soft refresh for concurrent forceRefresh calls", async () => {
      let storedToken = createValidTokenData({
        accessToken: "stored-access-token",
        refreshToken: "stored-refresh-token",
        createdAt: new Date(Date.now() - 58 * 60_000).toISOString(),
        expiresAt: new Date(Date.now() + 2 * 60_000).toISOString(),
      });
      let resolveSoftRefresh!: (value: typeof defaultTokenResponse) => void;
      const softRefresh = new Promise<typeof defaultTokenResponse>(
        (resolve) => {
          resolveSoftRefresh = resolve;
        },
      );
      let resolveRefreshStarted!: () => void;
      const refreshStarted = new Promise<void>((resolve) => {
        resolveRefreshStarted = resolve;
      });
      let refreshCall = 0;
      const refreshAccessToken = mock(() => {
        refreshCall++;
        resolveRefreshStarted();
        return refreshCall === 1
          ? softRefresh
          : Promise.resolve({
              accessToken: "force-access-token",
              refreshToken: "force-refresh-token",
              expiresIn: 3600,
            });
      });
      const authStorage = createMockAuthStorage({
        loadTokens: mock(() => Promise.resolve(storedToken)),
        loadClient: mock(() => Promise.resolve(defaultClientRegistration)),
        saveTokens: mock((_baseUrl, data) => {
          storedToken = data;
          return Promise.resolve();
        }),
      });
      const manager = new TokenManager({
        authService: createMockAuthService({ refreshAccessToken }),
        authStorage,
        mcpUrl: MCP_URL,
      });

      const softResult = manager.getToken();
      await refreshStarted;
      expect(refreshAccessToken).toHaveBeenCalledTimes(1);
      const forceResult1 = manager.forceRefresh();
      const forceResult2 = manager.forceRefresh();
      const getTokenDuringForce = manager.getToken();

      resolveSoftRefresh({
        accessToken: "soft-access-token",
        refreshToken: "soft-refresh-token",
        expiresIn: 3600,
      });

      expect(await softResult).toBe("soft-access-token");
      await expect(
        Promise.all([forceResult1, forceResult2, getTokenDuringForce]),
      ).resolves.toEqual([
        "soft-access-token",
        "soft-access-token",
        "soft-access-token",
      ]);
      expect(refreshAccessToken).toHaveBeenCalledTimes(1);
    });

    it("forceRefresh performs an endpoint refresh after an in-flight soft refresh reuses external storage", async () => {
      const cachedToken = createValidTokenData({
        accessToken: "cached-access-token",
        refreshToken: "cached-refresh-token",
        createdAt: new Date(Date.now() - 60_000).toISOString(),
        expiresAt: new Date(Date.now() + 3600_000).toISOString(),
      });
      const externalToken = createValidTokenData({
        accessToken: "external-access-token",
        refreshToken: "external-refresh-token",
        createdAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 3600_000).toISOString(),
      });
      let resolveExternalLoad!: (value: TokenData) => void;
      const externalLoad = new Promise<TokenData>((resolve) => {
        resolveExternalLoad = resolve;
      });
      let loadCall = 0;
      const loadTokens = mock(() => {
        loadCall++;
        if (loadCall === 1) return Promise.resolve(cachedToken);
        if (loadCall === 2) return externalLoad;
        return Promise.resolve(externalToken);
      });
      const refreshAccessToken = mock(() =>
        Promise.resolve({
          accessToken: "force-access-token",
          refreshToken: "force-refresh-token",
          expiresIn: 3600,
        }),
      );
      const authStorage = createMockAuthStorage({
        loadTokens,
        loadClient: mock(() => Promise.resolve(defaultClientRegistration)),
      });
      const manager = new TokenManager({
        authService: createMockAuthService({ refreshAccessToken }),
        authStorage,
        mcpUrl: MCP_URL,
      });

      expect(await manager.getToken()).toBe("cached-access-token");
      cachedToken.createdAt = new Date(Date.now() - 58 * 60_000).toISOString();
      cachedToken.expiresAt = new Date(Date.now() + 2 * 60_000).toISOString();

      const softResult = manager.getToken();
      const forceResult = manager.forceRefresh();
      resolveExternalLoad(externalToken);

      expect(await softResult).toBe("external-access-token");
      expect(await forceResult).toBe("force-access-token");
      expect(refreshAccessToken).toHaveBeenCalledTimes(1);
      expect(refreshAccessToken).toHaveBeenCalledWith(
        expect.objectContaining({ refreshToken: "external-refresh-token" }),
      );
    });

    it("getToken joins an in-flight forceRefresh even when the cached token looks fresh", async () => {
      const tokenData = createValidTokenData({
        accessToken: "cached-access-token",
        refreshToken: "cached-refresh-token",
        createdAt: new Date(Date.now() - 60_000).toISOString(),
        expiresAt: new Date(Date.now() + 3600_000).toISOString(),
      });
      let resolveRefresh!: (value: typeof defaultTokenResponse) => void;
      const refreshResponse = new Promise<typeof defaultTokenResponse>(
        (resolve) => {
          resolveRefresh = resolve;
        },
      );
      let resolveRefreshStarted!: () => void;
      const refreshStarted = new Promise<void>((resolve) => {
        resolveRefreshStarted = resolve;
      });
      const refreshAccessToken = mock(() => {
        resolveRefreshStarted();
        return refreshResponse;
      });
      const authStorage = createMockAuthStorage({
        loadTokens: mock(() => Promise.resolve(tokenData)),
        loadClient: mock(() => Promise.resolve(defaultClientRegistration)),
      });
      const manager = new TokenManager({
        authService: createMockAuthService({ refreshAccessToken }),
        authStorage,
        mcpUrl: MCP_URL,
      });

      expect(await manager.getToken()).toBe("cached-access-token");
      const forceResult = manager.forceRefresh();
      await refreshStarted;
      const getTokenDuringForce = manager.getToken();

      resolveRefresh({
        accessToken: "force-access-token",
        refreshToken: "force-refresh-token",
        expiresIn: 3600,
      });

      expect(await forceResult).toBe("force-access-token");
      expect(await getTokenDuringForce).toBe("force-access-token");
      expect(refreshAccessToken).toHaveBeenCalledTimes(1);
    });

    it("getToken joins forceRefresh that starts during its initial storage load", async () => {
      const tokenData = createValidTokenData({
        accessToken: "initial-access-token",
        refreshToken: "initial-refresh-token",
        createdAt: new Date(Date.now() - 60_000).toISOString(),
        expiresAt: new Date(Date.now() + 3600_000).toISOString(),
      });
      let resolveInitialLoad!: (value: TokenData) => void;
      const initialLoad = new Promise<TokenData>((resolve) => {
        resolveInitialLoad = resolve;
      });
      let loadCall = 0;
      const loadTokens = mock(() => {
        loadCall++;
        return loadCall === 1 ? initialLoad : Promise.resolve(tokenData);
      });
      let resolveRefresh!: (value: typeof defaultTokenResponse) => void;
      const refreshResponse = new Promise<typeof defaultTokenResponse>(
        (resolve) => {
          resolveRefresh = resolve;
        },
      );
      let resolveRefreshStarted!: () => void;
      const refreshStarted = new Promise<void>((resolve) => {
        resolveRefreshStarted = resolve;
      });
      const refreshAccessToken = mock(() => {
        resolveRefreshStarted();
        return refreshResponse;
      });
      const authStorage = createMockAuthStorage({
        loadTokens,
        loadClient: mock(() => Promise.resolve(defaultClientRegistration)),
      });
      const manager = new TokenManager({
        authService: createMockAuthService({ refreshAccessToken }),
        authStorage,
        mcpUrl: MCP_URL,
      });

      const getTokenResult = manager.getToken();
      const forceResult = manager.forceRefresh();
      await refreshStarted;

      resolveInitialLoad(tokenData);
      resolveRefresh({
        accessToken: "force-access-token",
        refreshToken: "force-refresh-token",
        expiresIn: 3600,
      });

      await expect(Promise.all([getTokenResult, forceResult])).resolves.toEqual(
        ["force-access-token", "force-access-token"],
      );
      expect(refreshAccessToken).toHaveBeenCalledTimes(1);
    });

    it("getToken joins a failing in-flight forceRefresh instead of returning cached tokens", async () => {
      const tokenData = createValidTokenData({
        accessToken: "cached-access-token",
        refreshToken: "cached-refresh-token",
        createdAt: new Date(Date.now() - 60_000).toISOString(),
        expiresAt: new Date(Date.now() + 3600_000).toISOString(),
      });
      let rejectRefresh!: (error: Error) => void;
      const refreshResponse = new Promise<never>((_resolve, reject) => {
        rejectRefresh = reject;
      });
      let resolveRefreshStarted!: () => void;
      const refreshStarted = new Promise<void>((resolve) => {
        resolveRefreshStarted = resolve;
      });
      const refreshAccessToken = mock(() => {
        resolveRefreshStarted();
        return refreshResponse;
      });
      const authStorage = createMockAuthStorage({
        loadTokens: mock(() => Promise.resolve(tokenData)),
        loadClient: mock(() => Promise.resolve(defaultClientRegistration)),
      });
      const manager = new TokenManager({
        authService: createMockAuthService({ refreshAccessToken }),
        authStorage,
        mcpUrl: MCP_URL,
      });

      expect(await manager.getToken()).toBe("cached-access-token");
      const forceResult = manager.forceRefresh();
      await refreshStarted;
      const getTokenDuringForce = manager.getToken();
      const results = Promise.allSettled([forceResult, getTokenDuringForce]);

      rejectRefresh(new Error("refresh failed"));

      const [forceOutcome, getTokenOutcome] = await results;
      expect(forceOutcome).toMatchObject({
        status: "rejected",
        reason: expect.objectContaining({ message: "refresh failed" }),
      });
      expect(getTokenOutcome).toMatchObject({
        status: "rejected",
        reason: expect.objectContaining({ message: "refresh failed" }),
      });
      expect(refreshAccessToken).toHaveBeenCalledTimes(1);
    });

    it("recovers externally updated tokens that preserve the same refresh token", async () => {
      const staleToken = createValidTokenData({
        accessToken: "stale-access-token",
        refreshToken: "same-refresh-token",
        createdAt: new Date(Date.now() - 7200_000).toISOString(),
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      });
      const freshToken = createValidTokenData({
        accessToken: "fresh-access-token",
        refreshToken: "same-refresh-token",
        createdAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 3600_000).toISOString(),
      });
      const loadTokens = mock<() => Promise<TokenData | null>>(() =>
        Promise.resolve(staleToken),
      );
      const authStorage = createMockAuthStorage({
        loadTokens,
        loadClient: mock(() => Promise.resolve(defaultClientRegistration)),
      });
      const manager = new TokenManager({
        authService: createMockAuthService({
          refreshAccessToken: mock(() => Promise.reject(new Error("stale"))),
        }),
        authStorage,
        mcpUrl: MCP_URL,
      });

      expect(await manager.getToken()).toBe("stale-access-token");
      loadTokens.mockImplementation(() => Promise.resolve(freshToken));

      const result = await manager.forceRefresh();

      expect(result).toBe("fresh-access-token");
      expect(authStorage.clearActiveTokensIfUnchanged).not.toHaveBeenCalled();
    });

    it("does not clear fresh tokens written after the first failed-refresh reload", async () => {
      const staleToken = createValidTokenData({
        accessToken: "stale-access-token",
        refreshToken: "stale-refresh-token",
        createdAt: new Date(Date.now() - 7200_000).toISOString(),
        expiresAt: new Date(Date.now() - 60_000).toISOString(),
      });
      const freshToken = createValidTokenData({
        accessToken: "fresh-access-token",
        refreshToken: "fresh-refresh-token",
        createdAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 3600_000).toISOString(),
      });
      const loadTokens = mock<() => Promise<TokenData | null>>(() =>
        Promise.resolve(staleToken),
      );
      const authStorage = createMockAuthStorage({
        loadTokens,
        loadClient: mock(() => Promise.resolve(defaultClientRegistration)),
      });
      const manager = new TokenManager({
        authService: createMockAuthService({
          refreshAccessToken: mock(() => Promise.reject(new Error("stale"))),
        }),
        authStorage,
        mcpUrl: MCP_URL,
      });

      loadTokens
        .mockImplementationOnce(() => Promise.resolve(staleToken))
        .mockImplementationOnce(() => Promise.resolve(staleToken))
        .mockImplementationOnce(() => Promise.resolve(freshToken));

      const result = await manager.getToken();

      expect(result).toBe("fresh-access-token");
      expect(authStorage.clearActiveTokensIfUnchanged).not.toHaveBeenCalled();
    });

    it("saves a rotated token without reading the store after the exchange", async () => {
      const staleToken = createValidTokenData({
        accessToken: "stale-access-token",
        refreshToken: "stale-refresh-token",
        createdAt: new Date(Date.now() - 7200_000).toISOString(),
        expiresAt: new Date(Date.now() - 60_000).toISOString(),
      });
      let exchanged = false;
      const loadTokens = mock(async () => {
        // The store stalls once the server has consumed the old refresh token.
        if (exchanged) throw new KeychainReadTimeoutError();
        return staleToken;
      });
      const authStorage = createMockAuthStorage({
        loadTokens,
        loadClient: mock(() => Promise.resolve(defaultClientRegistration)),
      });
      const manager = new TokenManager({
        authService: createMockAuthService({
          refreshAccessToken: mock(async () => {
            exchanged = true;
            return {
              accessToken: "rotated-access-token",
              refreshToken: "rotated-refresh-token",
              expiresIn: 3600,
            };
          }),
        }),
        authStorage,
        mcpUrl: MCP_URL,
      });

      expect(await manager.getToken()).toBe("rotated-access-token");
      expect(authStorage.saveTokens).toHaveBeenCalledTimes(1);
      expect(authStorage.saveTokens).toHaveBeenCalledWith(
        MCP_URL,
        expect.objectContaining({
          accessToken: "rotated-access-token",
          refreshToken: "rotated-refresh-token",
        }),
      );
      // The next call serves the saved token from memory.
      expect(await manager.getToken()).toBe("rotated-access-token");
      expect(loadTokens).toHaveBeenCalledTimes(2);
    });

    it.each([
      ["getToken", (manager: TokenManager) => manager.getToken()],
      ["forceRefresh", (manager: TokenManager) => manager.forceRefresh()],
    ])(
      "%s returns the new access token and reports once when the save fails",
      async (_name, refresh) => {
        const staleToken = createValidTokenData({
          createdAt: new Date(Date.now() - 7200_000).toISOString(),
          expiresAt: new Date(Date.now() - 60_000).toISOString(),
        });
        const authStorage = createMockAuthStorage({
          loadTokens: mock(() => Promise.resolve(staleToken)),
          loadClient: mock(() => Promise.resolve(defaultClientRegistration)),
          saveTokens: mock(() =>
            Promise.reject(
              new AuthStoragePolicyError(
                "System keychain is unavailable. Additional storage options.",
              ),
            ),
          ),
        });
        const authService = createMockAuthService();
        const manager = new TokenManager({
          authService,
          authStorage,
          mcpUrl: MCP_URL,
        });
        const stderr = spyOn(console, "error").mockImplementation(() => {});
        const mcpNotice = mock((_message: string) => {});
        try {
          const token = await keychainWaitNotice.run(mcpNotice, () =>
            refresh(manager),
          );
          expect(token).toBe(defaultTokenResponse.accessToken);
          expect(await manager.savedSignInStatus()).toBe("unsaved");
          // The unsaved tokens serve this process without another exchange.
          expect(await manager.getToken()).toBe(
            defaultTokenResponse.accessToken,
          );
          expect(authService.refreshAccessToken).toHaveBeenCalledTimes(1);
          expect(authStorage.saveTokens).toHaveBeenCalledTimes(1);
          expect(
            authStorage.clearActiveTokensIfUnchanged,
          ).not.toHaveBeenCalled();

          expect(await manager.refreshSignIn()).toEqual({
            saveFailure: "the system keychain is unavailable",
          });
          expect(authService.refreshAccessToken).toHaveBeenCalledTimes(1);

          // A second failed save in the same process is not reported again.
          await keychainWaitNotice.run(mcpNotice, () => manager.forceRefresh());
          expect(authStorage.saveTokens).toHaveBeenCalledTimes(2);
          const message =
            "Could not save your refreshed GitHits sign-in: the system keychain is unavailable. This session continues. Once credential storage is writable, sign in again:\n  githits login --force";
          expect(mcpNotice).toHaveBeenCalledTimes(1);
          expect(mcpNotice).toHaveBeenCalledWith(message, "warning");
          expect(stderr).toHaveBeenCalledTimes(1);
          expect(String(stderr.mock.calls[0]?.[0]).replace(/\s+/g, " ")).toBe(
            message.replace(/\s+/g, " "),
          );
        } finally {
          stderr.mockRestore();
        }
      },
    );

    it("does not send the spent refresh token again when a joined refresh fails to save", async () => {
      const staleToken = createValidTokenData({
        createdAt: new Date(Date.now() - 7200_000).toISOString(),
        expiresAt: new Date(Date.now() - 60_000).toISOString(),
      });
      const exchangeStarted = Promise.withResolvers<void>();
      const exchange = Promise.withResolvers<typeof defaultTokenResponse>();
      const refreshAccessToken = mock(() => {
        exchangeStarted.resolve();
        return exchange.promise;
      });
      const manager = new TokenManager({
        authService: createMockAuthService({ refreshAccessToken }),
        authStorage: createMockAuthStorage({
          loadTokens: mock(() => Promise.resolve(staleToken)),
          loadClient: mock(() => Promise.resolve(defaultClientRegistration)),
          saveTokens: mock(() =>
            Promise.reject(new Error("keychain write denied")),
          ),
        }),
        mcpUrl: MCP_URL,
      });
      const stderr = spyOn(console, "error").mockImplementation(() => {});
      try {
        const soft = manager.getToken();
        await exchangeStarted.promise;
        const forced = manager.forceRefresh();
        exchange.resolve(defaultTokenResponse);

        expect(await Promise.all([soft, forced])).toEqual([
          defaultTokenResponse.accessToken,
          defaultTokenResponse.accessToken,
        ]);
        expect(refreshAccessToken).toHaveBeenCalledTimes(1);
        expect(stderr).toHaveBeenCalledTimes(1);
      } finally {
        stderr.mockRestore();
      }
    });

    it("resets createdAt on refresh so a fresh token is not immediately refreshed again", async () => {
      const tokenData = createValidTokenData({
        createdAt: new Date(Date.now() - 58 * 60_000).toISOString(),
        expiresAt: new Date(Date.now() + 2 * 60_000).toISOString(),
      });
      const refreshMock = mock(() => Promise.resolve(defaultTokenResponse));
      const authStorage = createMockAuthStorage({
        loadTokens: mock(() => Promise.resolve(tokenData)),
        loadClient: mock(() => Promise.resolve(defaultClientRegistration)),
      });
      const manager = new TokenManager({
        authService: createMockAuthService({
          refreshAccessToken: refreshMock,
        }),
        authStorage,
        mcpUrl: MCP_URL,
      });

      const refreshed = await manager.getToken();
      const second = await manager.getToken();

      expect(refreshed).toBe(defaultTokenResponse.accessToken);
      expect(second).toBe(defaultTokenResponse.accessToken);
      expect(refreshMock).toHaveBeenCalledTimes(1);
      expect(authStorage.saveTokens).toHaveBeenCalledTimes(1);
    });
  });
});

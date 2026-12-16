import { describe, expect, it, mock, spyOn } from "bun:test";
import {
  ApiRateLimitError,
  OAuthNetworkError,
  OAuthTimeoutError,
  TokenRefreshError,
} from "@githits/core-internal";
import { AuthRequiredError } from "@githits/mcp/internal";
import {
  createMockAuthService,
  createMockAuthStorage,
  createValidTokenData,
  defaultClientRegistration,
  defaultTokenResponse,
} from "../services/test-helpers.js";
import { authStatusAction, authTokenAction } from "./auth-status.js";

it.each(["status", "token"])(
  "auth %s records a terminal rejection for doctor",
  async (command) => {
    const authDiagnostics = {
      recordClear: mock(async () => {}),
      load: mock(async () => null),
    };
    const expired = createValidTokenData({
      expiresAt: new Date(0).toISOString(),
    });
    const deps = {
      authStorage: createMockAuthStorage({
        loadTokens: mock(async () => expired),
        loadClient: mock(async () => defaultClientRegistration),
      }),
      authService: createMockAuthService({
        refreshAccessToken: mock(async () => {
          throw new TokenRefreshError(400, '{"error":"invalid_client"}');
        }),
      }),
      envApiToken: undefined,
      mcpUrl: "https://mcp.githits.com",
      authDiagnostics,
    };
    const log = spyOn(console, "log").mockImplementation(() => {});
    try {
      if (command === "status") await authStatusAction(deps);
      else
        await expect(
          authTokenAction(deps, { write: mock(() => {}) }),
        ).rejects.toBeInstanceOf(AuthRequiredError);
      expect(authDiagnostics.recordClear).toHaveBeenCalledWith(
        deps.mcpUrl,
        "terminal_invalid_client",
      );
    } finally {
      log.mockRestore();
    }
  },
);

describe("authStatusAction", () => {
  const mcpUrl = "https://mcp.githits.com";

  function createDeps(
    overrides: {
      authStorage?: ReturnType<typeof createMockAuthStorage>;
      authService?: ReturnType<typeof createMockAuthService>;
      envApiToken?: string;
    } = {},
  ) {
    return {
      authDiagnostics: {
        recordClear: mock(async () => {}),
        load: mock(async () => null),
      },
      authStorage: overrides.authStorage ?? createMockAuthStorage(),
      authService: overrides.authService ?? createMockAuthService(),
      mcpUrl,
      envApiToken: overrides.envApiToken ?? undefined,
    };
  }

  it("shows not authenticated when no tokens stored", async () => {
    const consoleSpy = spyOn(console, "log").mockImplementation(() => {});

    await authStatusAction(createDeps());

    const output = consoleSpy.mock.calls.map((c) => c[0]).join("\n");
    expect(output).toContain("Not authenticated");
    expect(output).toContain("githits login");
    consoleSpy.mockRestore();
  });

  it("shows authenticated status with valid token", async () => {
    const consoleSpy = spyOn(console, "log").mockImplementation(() => {});
    const authStorage = createMockAuthStorage({
      loadTokens: mock(() =>
        Promise.resolve(
          createValidTokenData({
            expiresAt: new Date(Date.now() + 3600_000).toISOString(),
          }),
        ),
      ),
      getStorageLocation: mock(() => "System keychain (githits)"),
    });

    await authStatusAction(createDeps({ authStorage }));

    const output = consoleSpy.mock.calls.map((c) => c[0]).join("\n");
    expect(output).toContain("Authenticated");
    expect(output).toContain(mcpUrl);
    expect(output).toContain("Storage:");
    expect(output).toContain("System keychain (githits)");
    consoleSpy.mockRestore();
  });

  it("shows expired status when token is expired and refresh fails", async () => {
    const consoleSpy = spyOn(console, "log").mockImplementation(() => {});
    const authStorage = createMockAuthStorage({
      loadTokens: mock(() =>
        Promise.resolve(
          createValidTokenData({
            expiresAt: new Date(Date.now() - 3600_000).toISOString(),
          }),
        ),
      ),
      // No client registration → refresh fails
    });

    await authStatusAction(createDeps({ authStorage }));

    const output = consoleSpy.mock.calls.map((c) => c[0]).join("\n");
    expect(output).toContain("Token expired");
    expect(output).toContain("githits login");
    consoleSpy.mockRestore();
  });

  it("shows authenticated after successful token refresh", async () => {
    const consoleSpy = spyOn(console, "log").mockImplementation(() => {});

    const expiredToken = createValidTokenData({
      expiresAt: new Date(Date.now() - 3600_000).toISOString(),
    });
    const authStorage = createMockAuthStorage({
      loadTokens: mock(() => Promise.resolve(expiredToken)),
      loadClient: mock(() => Promise.resolve(defaultClientRegistration)),
    });
    const authService = createMockAuthService();

    await authStatusAction(createDeps({ authStorage, authService }));

    const output = consoleSpy.mock.calls.map((c) => c[0]).join("\n");
    expect(output).toContain("Authenticated (token refreshed)");
    expect(output).toContain("Expires: in 60 minutes");
    expect(output).not.toContain("Token expired");
    expect(output).toContain("Storage:");
    consoleSpy.mockRestore();
  });

  it("shows the refreshed status when store reads stall after the exchange", async () => {
    const consoleSpy = spyOn(console, "log").mockImplementation(() => {});
    const expiredToken = createValidTokenData({
      expiresAt: new Date(Date.now() - 3600_000).toISOString(),
    });
    let exchanged = false;
    const authStorage = createMockAuthStorage({
      // A read after the exchange never settles, like a stalled keychain.
      loadTokens: mock(() =>
        exchanged
          ? new Promise<never>(() => {})
          : Promise.resolve(expiredToken),
      ),
      loadClient: mock(() => Promise.resolve(defaultClientRegistration)),
    });
    const authService = createMockAuthService({
      refreshAccessToken: mock(() => {
        exchanged = true;
        return Promise.resolve(defaultTokenResponse);
      }),
    });

    try {
      await authStatusAction(createDeps({ authStorage, authService }));

      const output = consoleSpy.mock.calls.map((c) => c[0]).join("\n");
      expect(output).toContain("Authenticated (token refreshed)");
      expect(output).toContain("Expires: in 60 minutes");
      expect(authStorage.saveTokens).toHaveBeenCalledTimes(1);
    } finally {
      consoleSpy.mockRestore();
    }
  });

  it("shows the stored sign-in as expired when the refreshed token could not be saved", async () => {
    const consoleSpy = spyOn(console, "log").mockImplementation(() => {});
    const stderr = spyOn(console, "error").mockImplementation(() => {});
    const expiredToken = createValidTokenData({
      accessToken: "expired-access-token",
      expiresAt: new Date(Date.now() - 3600_000).toISOString(),
    });
    const authStorage = createMockAuthStorage({
      loadTokens: mock(() => Promise.resolve(expiredToken)),
      loadClient: mock(() => Promise.resolve(defaultClientRegistration)),
      saveTokens: mock(() => Promise.reject(new Error("write denied"))),
    });

    try {
      await authStatusAction(
        createDeps({ authStorage, authService: createMockAuthService() }),
      );

      const output = consoleSpy.mock.calls.map((c) => c[0]).join("\n");
      expect(output).toContain("Token expired");
      expect(output).not.toContain("Authenticated");
      expect(output).toContain("githits login");
      expect(stderr).toHaveBeenCalledTimes(1);
    } finally {
      consoleSpy.mockRestore();
      stderr.mockRestore();
    }
  });

  it.each(["   ", "fixture\nline", "\nfixture"])(
    "rejects malformed overrides without reading saved sign-in",
    async (envApiToken) => {
      const deps = createDeps({ envApiToken });
      await expect(authStatusAction(deps)).rejects.toThrow(
        "Set it to your GitHits API token, or unset it to use your saved GitHits sign-in.",
      );
      expect(deps.authStorage.loadTokens).not.toHaveBeenCalled();
    },
  );

  it("shows env token info when envApiToken is provided", async () => {
    const consoleSpy = spyOn(console, "log").mockImplementation(() => {});
    const envApiToken = "ghi-env-token";

    await authStatusAction(
      createDeps({
        envApiToken,
      }),
    );

    const output = consoleSpy.mock.calls.map((c) => c[0]).join("\n");
    expect(output).toContain("environment variable");
    expect(output).toContain("GITHITS_API_TOKEN");
    expect(output).not.toContain("Token:");
    expect(output).not.toContain(envApiToken.slice(0, 8));
    consoleSpy.mockRestore();
  });

  it("shows never for token without expiry", async () => {
    const consoleSpy = spyOn(console, "log").mockImplementation(() => {});
    const authStorage = createMockAuthStorage({
      loadTokens: mock(() =>
        Promise.resolve(createValidTokenData({ expiresAt: null })),
      ),
    });

    await authStatusAction(createDeps({ authStorage }));

    const output = consoleSpy.mock.calls.map((c) => c[0]).join("\n");
    expect(output).toContain("never");
    consoleSpy.mockRestore();
  });
});

describe("authTokenAction", () => {
  const mcpUrl = "https://mcp.githits.com";

  function createDeps(
    overrides: {
      authStorage?: ReturnType<typeof createMockAuthStorage>;
      authService?: ReturnType<typeof createMockAuthService>;
      envApiToken?: string;
    } = {},
  ) {
    return {
      authDiagnostics: {
        recordClear: mock(async () => {}),
        load: mock(async () => null),
      },
      authStorage: overrides.authStorage ?? createMockAuthStorage(),
      authService: overrides.authService ?? createMockAuthService(),
      mcpUrl,
      envApiToken: overrides.envApiToken ?? undefined,
    };
  }

  function createOutput() {
    const chunks: string[] = [];
    return {
      output: { write: mock((text: string) => chunks.push(text)) },
      chunks,
    };
  }

  it("prints the env token without reading local storage", async () => {
    const authStorage = createMockAuthStorage();
    const { output, chunks } = createOutput();

    await authTokenAction(
      createDeps({ authStorage, envApiToken: "ghi-env-token" }),
      output,
    );

    expect(chunks).toEqual(["ghi-env-token\n"]);
    expect(authStorage.loadTokens).not.toHaveBeenCalled();
  });

  it("prints a stored unexpired token", async () => {
    const authStorage = createMockAuthStorage({
      loadTokens: mock(() =>
        Promise.resolve(
          createValidTokenData({
            accessToken: "ghi-stored-token",
            expiresAt: new Date(Date.now() + 3600_000).toISOString(),
          }),
        ),
      ),
    });
    const authService = createMockAuthService();
    const { output, chunks } = createOutput();

    await authTokenAction(createDeps({ authStorage, authService }), output);

    expect(chunks).toEqual(["ghi-stored-token\n"]);
    expect(authService.refreshAccessToken).not.toHaveBeenCalled();
  });

  it("prints a stored token without expiry", async () => {
    const authStorage = createMockAuthStorage({
      loadTokens: mock(() =>
        Promise.resolve(
          createValidTokenData({
            accessToken: "ghi-never-expiring",
            expiresAt: null,
          }),
        ),
      ),
    });
    const { output, chunks } = createOutput();

    await authTokenAction(createDeps({ authStorage }), output);

    expect(chunks).toEqual(["ghi-never-expiring\n"]);
  });

  it("refreshes and prints an expired token", async () => {
    const expiredToken = createValidTokenData({
      accessToken: "ghi-expired-token",
      expiresAt: new Date(Date.now() - 3600_000).toISOString(),
    });
    const authStorage = createMockAuthStorage({
      loadTokens: mock(() => Promise.resolve(expiredToken)),
      loadClient: mock(() => Promise.resolve(defaultClientRegistration)),
    });
    const authService = createMockAuthService({
      refreshAccessToken: mock(() =>
        Promise.resolve({
          accessToken: "ghi-refreshed-token",
          refreshToken: "refresh-token",
          expiresIn: 3600,
        }),
      ),
    });
    const { output, chunks } = createOutput();

    await authTokenAction(createDeps({ authStorage, authService }), output);

    expect(chunks).toEqual(["ghi-refreshed-token\n"]);
    expect(authService.refreshAccessToken).toHaveBeenCalledTimes(1);
  });

  it("throws AuthRequiredError when unauthenticated", async () => {
    const { output } = createOutput();

    await expect(authTokenAction(createDeps(), output)).rejects.toBeInstanceOf(
      AuthRequiredError,
    );
    expect(output.write).not.toHaveBeenCalled();
  });

  for (const error of [
    new OAuthNetworkError(),
    new OAuthTimeoutError(1000),
    new ApiRateLimitError("Too many GitHits sign-in requests.", 7),
    new TokenRefreshError(503, '{"error":"invalid_grant"}'),
    new TokenRefreshError(504, ""),
  ]) {
    it(`preserves the session and propagates ${error.message}`, async () => {
      const authStorage = createMockAuthStorage({
        loadTokens: mock(async () =>
          createValidTokenData({
            expiresAt: "2020-01-01T00:00:00Z",
            createdAt: "2019-01-01T00:00:00Z",
          }),
        ),
        loadClient: mock(async () => defaultClientRegistration),
      });
      const authService = createMockAuthService({
        refreshAccessToken: mock(async () => {
          throw error;
        }),
      });
      const { output, chunks } = createOutput();
      await expect(
        authTokenAction(createDeps({ authStorage, authService }), output),
      ).rejects.toBe(error);
      expect(chunks).toEqual([]);
      expect(authStorage.clearActiveTokensIfUnchanged).not.toHaveBeenCalled();
      expect(authStorage.saveTokens).not.toHaveBeenCalled();
    });
  }

  it.each(["invalid_grant", "invalid_client"])(
    "asks for sign-in after the issuer rejects credentials with %s",
    async (reason) => {
      const expired = createValidTokenData({
        expiresAt: "2020-01-01T00:00:00Z",
      });
      const authStorage = createMockAuthStorage({
        loadTokens: mock(async () => expired),
        loadClient: mock(async () => defaultClientRegistration),
      });
      const authService = createMockAuthService({
        refreshAccessToken: mock(async () => {
          throw new TokenRefreshError(400, JSON.stringify({ error: reason }));
        }),
      });
      const { output, chunks } = createOutput();
      await expect(
        authTokenAction(createDeps({ authStorage, authService }), output),
      ).rejects.toThrow("Authentication required to print token.");
      expect(chunks).toEqual([]);
      expect(authStorage.clearActiveTokensIfUnchanged).toHaveBeenCalledWith(
        mcpUrl,
        expired,
      );
      expect(authStorage.clearActiveClient).toHaveBeenCalledTimes(
        reason === "invalid_client" ? 1 : 0,
      );
    },
  );

  it("throws AuthRequiredError when expired token cannot refresh", async () => {
    const authStorage = createMockAuthStorage({
      loadTokens: mock(() =>
        Promise.resolve(
          createValidTokenData({
            expiresAt: new Date(Date.now() - 3600_000).toISOString(),
          }),
        ),
      ),
    });
    const { output } = createOutput();

    await expect(
      authTokenAction(createDeps({ authStorage }), output),
    ).rejects.toBeInstanceOf(AuthRequiredError);
    expect(output.write).not.toHaveBeenCalled();
  });
});

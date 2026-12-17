import { describe, expect, it, mock, spyOn } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  FetchTimeoutError,
  OAuthNetworkError,
  OAuthTimeoutError,
} from "@githits/core-internal";
import { TokenExchangeError } from "../services/auth-service.js";
import { AuthStorageImpl } from "../services/auth-storage.js";
import { FileSystemServiceImpl } from "../services/filesystem-service.js";
import { KeychainReadTimeoutError } from "../services/keyring-service.js";
import { LockedAuthStorage } from "../services/locked-auth-storage.js";
import {
  createMockAuthService,
  createMockAuthStorage,
  createMockBrowserService,
  createValidTokenData,
} from "../services/test-helpers.js";
import {
  loginAction,
  loginFlow,
  printAutoLoginRecoveryHint,
  silentLoginOutput,
} from "./login.js";

const existingClient = {
  clientId: "fixture-client",
  clientSecret: "fixture-secret",
  redirectUri: "http://127.0.0.1:8080/callback",
  registeredAt: "2025-01-01T00:00:00Z",
};

async function createFileAuthFixture(): Promise<{
  storage: () => LockedAuthStorage;
  cleanup: () => Promise<void>;
}> {
  const home = await mkdtemp(join(tmpdir(), "githits-login-fixture-"));
  const fs = new (class extends FileSystemServiceImpl {
    override getHomeDir(): string {
      return home;
    }
  })();
  return {
    storage: () =>
      new LockedAuthStorage(new AuthStorageImpl(fs, join(home, "auth")), fs),
    cleanup: () => rm(home, { recursive: true, force: true }),
  };
}

describe("loginAction", () => {
  const mcpUrl = "https://mcp.githits.com";

  it("completes full OAuth flow successfully", async () => {
    const consoleSpy = spyOn(console, "log").mockImplementation(() => {});
    const authService = createMockAuthService();
    const authStorage = createMockAuthStorage();
    const browserService = createMockBrowserService();

    await loginAction(
      { port: 8080 },
      { authService, authStorage, browserService, mcpUrl },
    );

    expect(authService.discoverEndpoints).toHaveBeenCalledWith(mcpUrl);
    expect(authService.generatePkceParams).toHaveBeenCalled();
    expect(authService.startCallbackServer).toHaveBeenCalledWith(
      8080,
      "test-state",
    );
    expect(browserService.open).toHaveBeenCalled();
    expect(authService.exchangeCodeForTokens).toHaveBeenCalled();
    expect(authStorage.saveAuthSession).toHaveBeenCalledWith(
      expect.stringContaining("__githits_storage_probe__"),
      expect.any(Object),
      expect.any(Object),
    );
    const output = consoleSpy.mock.calls
      .map((call) => String(call[0]))
      .join("\n");
    expect(output).toContain("Logged in successfully.");
    expect(output).toContain("You're ready to use GitHits.");
    expect(output).not.toContain("Token expires");
    expect(output).not.toContain("Environment:");

    consoleSpy.mockRestore();
  });

  it("skips login when already authenticated", async () => {
    const consoleSpy = spyOn(console, "log").mockImplementation(() => {});
    const authStorage = createMockAuthStorage({
      loadTokens: mock(() =>
        Promise.resolve(
          createValidTokenData({
            expiresAt: new Date(Date.now() + 3600_000).toISOString(),
          }),
        ),
      ),
    });

    await loginAction(
      {},
      {
        authService: createMockAuthService(),
        authStorage,
        browserService: createMockBrowserService(),
        mcpUrl,
      },
    );

    expect(authStorage.saveAuthSession).not.toHaveBeenCalledWith(
      mcpUrl,
      expect.any(Object),
      expect.any(Object),
    );
    const output = consoleSpy.mock.calls
      .map((call) => String(call[0]))
      .join("\n");
    expect(output).toContain("Already logged in.");
    expect(output).toContain("You're ready to use GitHits.");
    expect(output).not.toContain("Environment:");
    consoleSpy.mockRestore();
  });

  it("forces re-authentication with --force flag", async () => {
    const consoleSpy = spyOn(console, "log").mockImplementation(() => {});
    const authStorage = createMockAuthStorage({
      loadTokens: mock(() =>
        Promise.resolve(
          createValidTokenData({
            expiresAt: new Date(Date.now() + 3600_000).toISOString(),
          }),
        ),
      ),
    });

    await loginAction(
      { force: true, port: 8080 },
      {
        authService: createMockAuthService(),
        authStorage,
        browserService: createMockBrowserService(),
        mcpUrl,
      },
    );

    expect(authStorage.saveAuthSession).toHaveBeenCalledWith(
      mcpUrl,
      expect.any(Object),
      expect.any(Object),
    );
    consoleSpy.mockRestore();
  });

  it("shows URL instead of opening browser with --no-browser", async () => {
    const consoleSpy = spyOn(console, "log").mockImplementation(() => {});
    const browserService = createMockBrowserService();

    await loginAction(
      { browser: false, port: 8080 },
      {
        authService: createMockAuthService(),
        authStorage: createMockAuthStorage(),
        browserService,
        mcpUrl,
      },
    );

    expect(browserService.open).not.toHaveBeenCalled();
    const output = consoleSpy.mock.calls
      .map((call) => String(call[0]))
      .join("\n");
    expect(output).toContain(
      "The sign-in callback is listening on 127.0.0.1:8080 on this machine.",
    );
    expect(output).toContain("ssh -N -L 8080:127.0.0.1:8080 user@remote-host");
    consoleSpy.mockRestore();
  });

  it("reuses existing DCR client registration", async () => {
    const consoleSpy = spyOn(console, "log").mockImplementation(() => {});
    const authStorage = createMockAuthStorage({
      loadTokens: mock(async () =>
        createValidTokenData({ expiresAt: "2025-01-01T00:00:00Z" }),
      ),
      loadClient: mock(() =>
        Promise.resolve({
          clientId: "existing-client",
          clientSecret: "existing-secret",
          redirectUri: "http://127.0.0.1:8080/callback",
          registeredAt: "2025-01-01T00:00:00Z",
        }),
      ),
    });
    const authService = createMockAuthService();

    await loginAction(
      { port: 8080 },
      {
        authService,
        authStorage,
        browserService: createMockBrowserService(),
        mcpUrl,
      },
    );

    expect(authService.registerClient).not.toHaveBeenCalled();
    expect(authService.buildAuthUrl).toHaveBeenCalledWith(
      expect.objectContaining({
        redirectUri:
          "http://127.0.0.1:8080/callback?utm_source=githits-cli&utm_medium=cli&utm_campaign=cli-auth",
      }),
    );
    expect(authService.exchangeCodeForTokens).toHaveBeenCalledWith(
      expect.objectContaining({
        redirectUri:
          "http://127.0.0.1:8080/callback?utm_source=githits-cli&utm_medium=cli&utm_campaign=cli-auth",
      }),
    );
    consoleSpy.mockRestore();
  });

  it("registers new client when none exists", async () => {
    const consoleSpy = spyOn(console, "log").mockImplementation(() => {});
    const authStorage = createMockAuthStorage();
    const authService = createMockAuthService();

    await loginAction(
      { port: 8080 },
      {
        authService,
        authStorage,
        browserService: createMockBrowserService(),
        mcpUrl,
      },
    );

    expect(authService.registerClient).toHaveBeenCalled();
    expect(authService.registerClient).toHaveBeenCalledWith({
      registrationEndpoint: "https://accounts.githits.com/oauth/register",
      redirectUris: [
        "http://127.0.0.1:8080/callback",
        "http://127.0.0.1:8080/callback?utm_source=githits-cli&utm_medium=cli&utm_campaign=cli-auth",
      ],
    });
    expect(authStorage.saveAuthSession).toHaveBeenCalledWith(
      mcpUrl,
      expect.any(Object),
      expect.any(Object),
    );
    consoleSpy.mockRestore();
  });

  it("reports an invalid environment before probing storage", async () => {
    const previous = process.env.GITHITS_ENV;
    const authStorage = createMockAuthStorage({
      saveAuthSession: mock(() => Promise.reject(new Error("keychain locked"))),
    });
    try {
      process.env.GITHITS_ENV = "invalid";
      await expect(
        loginFlow(
          {},
          {
            authService: createMockAuthService(),
            authStorage,
            browserService: createMockBrowserService(),
            mcpUrl,
          },
          silentLoginOutput,
        ),
      ).rejects.toThrow("Invalid GITHITS_ENV");
      expect(authStorage.saveAuthSession).not.toHaveBeenCalled();
    } finally {
      if (previous === undefined) delete process.env.GITHITS_ENV;
      else process.env.GITHITS_ENV = previous;
    }
  });

  it("fails before remote registration when storage preflight fails", async () => {
    const consoleSpy = spyOn(console, "log").mockImplementation(() => {});
    const authStorage = createMockAuthStorage({
      saveAuthSession: mock(() => Promise.reject(new Error("keychain locked"))),
    });
    const authService = createMockAuthService();
    const browserService = createMockBrowserService();

    const result = await loginFlow(
      { port: 8080 },
      { authService, authStorage, browserService, mcpUrl },
    );

    expect(result.status).toBe("failed");
    expect(result.message).toContain("Could not save your GitHits sign-in");
    expect(authService.discoverEndpoints).not.toHaveBeenCalled();
    expect(authService.registerClient).not.toHaveBeenCalled();
    expect(browserService.open).not.toHaveBeenCalled();
    consoleSpy.mockRestore();
  });

  it("registers a fresh client without disturbing stored records before exchange", async () => {
    const consoleSpy = spyOn(console, "log").mockImplementation(() => {});
    const authStorage = createMockAuthStorage({
      loadClient: mock(async () => existingClient),
    });
    const authService = createMockAuthService();

    await loginAction(
      { port: 8080 },
      {
        authService,
        authStorage,
        browserService: createMockBrowserService(),
        mcpUrl,
      },
    );

    expect(authStorage.loadClient).not.toHaveBeenCalled();
    expect(authStorage.clearActiveClient).not.toHaveBeenCalled();
    expect(authStorage.clearClient).not.toHaveBeenCalled();
    expect(authService.registerClient).toHaveBeenCalled();
    expect(authStorage.saveAuthSession).toHaveBeenCalledWith(
      mcpUrl,
      expect.any(Object),
      expect.any(Object),
    );
    consoleSpy.mockRestore();
  });

  it("clears a reused client only when the exchange explicitly rejects it", async () => {
    const tokens = createValidTokenData();
    const authStorage = createMockAuthStorage({
      loadTokens: mock(async () => tokens),
      loadClient: mock(async () => existingClient),
    });
    const result = await loginFlow(
      { force: true, port: 8080 },
      {
        authService: createMockAuthService({
          exchangeCodeForTokens: mock(async () => {
            throw new TokenExchangeError(
              401,
              '{"error_code":"invalid_client"}',
            );
          }),
        }),
        authStorage,
        browserService: createMockBrowserService(),
        mcpUrl,
      },
      silentLoginOutput,
    );

    expect(result.status).toBe("failed");
    expect(authStorage.clearActiveClient).toHaveBeenCalledWith(mcpUrl);
    expect(authStorage.clearClient).not.toHaveBeenCalled();
  });

  it("keeps the original exchange error if rejected-client cleanup fails", async () => {
    const tokens = createValidTokenData();
    const authStorage = createMockAuthStorage({
      loadTokens: mock(async () => tokens),
      loadClient: mock(async () => existingClient),
      clearActiveClient: mock(async () => {
        throw new Error("storage failure");
      }),
    });
    const result = await loginFlow(
      { force: true, port: 8080 },
      {
        authService: createMockAuthService({
          exchangeCodeForTokens: mock(async () => {
            throw new TokenExchangeError(401, '{"error":"invalid_client"}');
          }),
        }),
        authStorage,
        browserService: createMockBrowserService(),
        mcpUrl,
      },
      silentLoginOutput,
    );
    expect(result.status).toBe("failed");
    expect(result.message).toBe(
      "Failed to complete authentication: Token exchange failed with HTTP 401. invalid_client",
    );
    expect(authStorage.clearActiveClient).toHaveBeenCalledWith(mcpUrl);
  });

  it("does not clear client when tokens are still valid", async () => {
    const consoleSpy = spyOn(console, "log").mockImplementation(() => {});
    const authStorage = createMockAuthStorage({
      loadTokens: mock(() =>
        Promise.resolve(
          createValidTokenData({
            expiresAt: new Date(Date.now() + 3600_000).toISOString(),
          }),
        ),
      ),
    });

    await loginAction(
      {},
      {
        authService: createMockAuthService(),
        authStorage,
        browserService: createMockBrowserService(),
        mcpUrl,
      },
    );

    expect(authStorage.clearActiveClient).not.toHaveBeenCalledWith(mcpUrl);
    expect(authStorage.saveAuthSession).not.toHaveBeenCalledWith(
      mcpUrl,
      expect.any(Object),
      expect.any(Object),
    );
    consoleSpy.mockRestore();
  });

  it("does not clear client when tokens are expired but present", async () => {
    const consoleSpy = spyOn(console, "log").mockImplementation(() => {});
    const authStorage = createMockAuthStorage({
      loadTokens: mock(() =>
        Promise.resolve(
          createValidTokenData({
            expiresAt: new Date(Date.now() - 3600_000).toISOString(),
          }),
        ),
      ),
    });

    await loginAction(
      { port: 8080 },
      {
        authService: createMockAuthService(),
        authStorage,
        browserService: createMockBrowserService(),
        mcpUrl,
      },
    );

    expect(authStorage.clearActiveClient).not.toHaveBeenCalledWith(mcpUrl);
    expect(authStorage.saveAuthSession).toHaveBeenCalledWith(
      mcpUrl,
      expect.any(Object),
      expect.any(Object),
    );
    consoleSpy.mockRestore();
  });

  it("proceeds with login when token is expired", async () => {
    const consoleSpy = spyOn(console, "log").mockImplementation(() => {});
    const authStorage = createMockAuthStorage({
      loadTokens: mock(() =>
        Promise.resolve(
          createValidTokenData({
            expiresAt: new Date(Date.now() - 3600_000).toISOString(),
          }),
        ),
      ),
    });

    await loginAction(
      { port: 8080 },
      {
        authService: createMockAuthService(),
        authStorage,
        browserService: createMockBrowserService(),
        mcpUrl,
      },
    );

    expect(authStorage.saveAuthSession).toHaveBeenCalledWith(
      mcpUrl,
      expect.any(Object),
      expect.any(Object),
    );
    consoleSpy.mockRestore();
  });
});

describe("loginFlow", () => {
  const mcpUrl = "https://mcp.githits.com";

  it("preserves a keychain read timeout for the CLI error boundary", async () => {
    const timeout = new KeychainReadTimeoutError();
    const authService = createMockAuthService();
    await expect(
      loginFlow(
        {},
        {
          authService,
          authStorage: createMockAuthStorage({
            loadTokens: mock(async () => {
              throw timeout;
            }),
          }),
          browserService: createMockBrowserService(),
          mcpUrl,
        },
        silentLoginOutput,
      ),
    ).rejects.toBe(timeout);
    expect(authService.discoverEndpoints).not.toHaveBeenCalled();
  });

  it("returns success after completing OAuth flow", async () => {
    const consoleSpy = spyOn(console, "log").mockImplementation(() => {});
    const close = mock(() => Promise.resolve());
    const authService = createMockAuthService({
      startCallbackServer: mock((port: number) =>
        Promise.resolve({
          port: port || 49152,
          result: Promise.resolve({
            type: "success",
            code: "test-code",
            state: "test-state",
          } as const),
          close,
        }),
      ),
    });

    const result = await loginFlow(
      { port: 8080 },
      {
        authService,
        authStorage: createMockAuthStorage(),
        browserService: createMockBrowserService(),
        mcpUrl,
      },
    );

    expect(result.status).toBe("success");
    expect(result.message).toContain("Logged in successfully");
    expect(close).toHaveBeenCalledTimes(1);
    consoleSpy.mockRestore();
  });

  it.each([
    [
      new OAuthNetworkError(),
      "The GitHits sign-in service could not be reached.",
    ],
    [
      new OAuthTimeoutError(100),
      "The GitHits sign-in service did not respond in time.",
    ],
  ] as const)(
    "identifies a post-callback transport failure (%s)",
    async (error, reason) => {
      const result = await loginFlow(
        { port: 8080 },
        {
          authService: createMockAuthService({
            exchangeCodeForTokens: mock(async () => {
              throw error;
            }),
          }),
          authStorage: createMockAuthStorage(),
          browserService: createMockBrowserService(),
          mcpUrl,
        },
        silentLoginOutput,
      );
      expect(result).toEqual({
        status: "failed",
        message: `Could not finish sign-in: ${reason}`,
        action: "Check your connection and proxy settings, then try again.",
        retryable: true,
      });
    },
  );

  for (const [name, error, expected] of [
    [
      "network failure",
      new TypeError("fetch failed"),
      "Could not reach GitHits to start sign-in",
    ],
    [
      "fetch timeout",
      new FetchTimeoutError(100),
      "GitHits timed out while starting sign-in",
    ],
    [
      "abort",
      new DOMException("aborted", "AbortError"),
      "GitHits timed out while starting sign-in",
    ],
  ] as const) {
    it(`returns a friendly result for discovery ${name}`, async () => {
      const authService = createMockAuthService({
        discoverEndpoints: mock(() => Promise.reject(error)),
      });
      const browserService = createMockBrowserService();

      const result = await loginFlow(
        { port: 8080 },
        {
          authService,
          authStorage: createMockAuthStorage(),
          browserService,
          mcpUrl,
        },
        silentLoginOutput,
      );

      expect(result).toEqual({
        status: "failed",
        message: expect.stringContaining(expected),
      });
      expect(authService.registerClient).not.toHaveBeenCalled();
      expect(browserService.open).not.toHaveBeenCalled();
    });
  }

  it.each([false, true])(
    "replaces a denied saved port (replacement fails: %s)",
    async (failReplacement) => {
      const start = createMockAuthService().startCallbackServer;
      const authService = createMockAuthService({
        startCallbackServer: mock(async (port: number, state: string) => {
          if (port !== 0)
            throw Object.assign(new Error("Permission denied"), {
              code: "EACCES",
            });
          if (failReplacement) throw new Error("System port unavailable");
          return start(port, state);
        }),
      });
      const result = await loginFlow(
        { force: true },
        {
          authService,
          authStorage: createMockAuthStorage({
            loadTokens: mock(async () => createValidTokenData()),
            loadClient: mock(async () => existingClient),
          }),
          browserService: createMockBrowserService(),
          mcpUrl,
        },
        silentLoginOutput,
      );
      expect(authService.startCallbackServer).toHaveBeenCalledTimes(2);
      expect(authService.startCallbackServer).toHaveBeenNthCalledWith(
        1,
        8080,
        "test-state",
      );
      expect(authService.startCallbackServer).toHaveBeenNthCalledWith(
        2,
        0,
        "test-state",
      );
      if (failReplacement) {
        expect(result).toEqual({
          status: "failed",
          message: "Failed to start callback server: System port unavailable",
        });
        expect(authService.registerClient).not.toHaveBeenCalled();
      } else {
        expect(result.status).toBe("success");
        expect(authService.registerClient).toHaveBeenCalledWith(
          expect.objectContaining({
            redirectUris: expect.arrayContaining([
              "http://127.0.0.1:49152/callback",
            ]),
          }),
        );
      }
    },
  );

  it("returns a failed result when new-client registration rejects", async () => {
    const close = mock(async () => {});
    const authService = createMockAuthService({
      startCallbackServer: mock(async () => ({
        port: 49152,
        result: new Promise<never>(() => {}),
        close,
      })),
      registerClient: mock(() =>
        Promise.reject(new Error("registration unavailable")),
      ),
    });
    const browserService = createMockBrowserService();

    const result = await loginFlow(
      {},
      {
        authService,
        authStorage: createMockAuthStorage(),
        browserService,
        mcpUrl,
      },
      silentLoginOutput,
    );

    expect(result).toEqual({
      status: "failed",
      message: "Could not start sign-in: registration unavailable",
    });
    expect(authService.startCallbackServer).toHaveBeenCalledWith(
      0,
      "test-state",
    );
    expect(authService.registerClient).toHaveBeenCalledWith(
      expect.objectContaining({
        redirectUris: expect.arrayContaining([
          "http://127.0.0.1:49152/callback",
        ]),
      }),
    );
    expect(close).toHaveBeenCalledTimes(1);
    expect(browserService.open).not.toHaveBeenCalled();
  });

  it("normalizes and bounds protocol failure messages", async () => {
    const authService = createMockAuthService({
      registerClient: mock(() =>
        Promise.reject(new Error(`first line\nsecond line ${"x".repeat(600)}`)),
      ),
    });

    const result = await loginFlow(
      { port: 8080 },
      {
        authService,
        authStorage: createMockAuthStorage(),
        browserService: createMockBrowserService(),
        mcpUrl,
      },
      silentLoginOutput,
    );

    expect(result.message).not.toContain("\n");
    expect(result.message).toContain("first line second line");
    expect(result.message.length).toBeLessThan(550);
  });

  it("does not serialize non-Error storage failures", async () => {
    const authStorage = createMockAuthStorage({
      saveAuthSession: mock(() => Promise.reject({ secret: "hidden" })),
    });

    const result = await loginFlow(
      { port: 8080 },
      {
        authService: createMockAuthService(),
        authStorage,
        browserService: createMockBrowserService(),
        mcpUrl,
      },
      silentLoginOutput,
    );

    expect(result.message).toBe(
      "Could not save your GitHits sign-in: Unexpected error.",
    );
    expect(result.message).not.toContain("hidden");
  });

  it("returns a failed result when changed-port registration rejects", async () => {
    const authStorage = createMockAuthStorage({
      loadTokens: mock(() =>
        Promise.resolve(
          createValidTokenData({
            expiresAt: new Date(Date.now() + 3600_000).toISOString(),
          }),
        ),
      ),
      loadClient: mock(() =>
        Promise.resolve({
          clientId: "existing-client",
          clientSecret: "existing-secret",
          redirectUri: "http://127.0.0.1:8080/callback",
          registeredAt: "2025-01-01T00:00:00Z",
        }),
      ),
    });
    const authService = createMockAuthService({
      registerClient: mock(() =>
        Promise.reject(new Error("registration unavailable")),
      ),
    });

    const result = await loginFlow(
      { force: true, port: 9090 },
      {
        authService,
        authStorage,
        browserService: createMockBrowserService(),
        mcpUrl,
      },
      silentLoginOutput,
    );

    expect(result.status).toBe("failed");
    expect(result.message).toContain("registration unavailable");
    expect(authStorage.clearActiveClient).not.toHaveBeenCalledWith(mcpUrl);
  });

  it("tells the user to force login when the exchanged credentials cannot be saved", async () => {
    const saveAuthSession = mock((baseUrl: string) =>
      baseUrl.includes("__githits_storage_probe__")
        ? Promise.resolve()
        : Promise.reject(new Error("keychain write failed")),
    );
    const authStorage = createMockAuthStorage({ saveAuthSession });

    const result = await loginFlow(
      { port: 8080 },
      {
        authService: createMockAuthService(),
        authStorage,
        browserService: createMockBrowserService(),
        mcpUrl,
      },
      silentLoginOutput,
    );

    expect(result).toEqual({
      status: "failed",
      recovery: {
        kind: "unsaved",
        reason: "GitHits could not write the sign-in file.",
      },
      message:
        "Sign-in completed, but GitHits could not save your credentials. Once credential storage is writable, run `githits login --force`.\nkeychain write failed",
    });
    expect(saveAuthSession).toHaveBeenCalledTimes(2);

    const consoleSpy = spyOn(console, "error").mockImplementation(() => {});
    try {
      printAutoLoginRecoveryHint(result.message);
      expect(consoleSpy).not.toHaveBeenCalled();
    } finally {
      consoleSpy.mockRestore();
    }
  });

  it("routes progress through the provided reporter instead of stdout", async () => {
    const consoleSpy = spyOn(console, "log").mockImplementation(() => {});
    const writes: string[] = [];

    const result = await loginFlow(
      { port: 8080 },
      {
        authService: createMockAuthService(),
        authStorage: createMockAuthStorage(),
        browserService: createMockBrowserService(),
        mcpUrl,
      },
      {
        write: (message: string) => {
          writes.push(message);
        },
      },
    );

    expect(result.status).toBe("success");
    expect(writes).toContain("Opening browser for GitHits sign-in...\n");
    expect(writes).toContain("If the browser did not open, open this URL:\n");
    expect(
      writes.some((message) =>
        message.startsWith("  https://accounts.githits.com/oauth/authorize?"),
      ),
    ).toBe(true);
    expect(writes).toContain("Waiting for sign-in to finish...\n");
    expect(writes).toContain(
      "Sign-in callback received. Completing authentication...\n",
    );
    expect(consoleSpy).not.toHaveBeenCalled();
    consoleSpy.mockRestore();
  });

  it("continues authentication while the callback server is closing", async () => {
    let closeStarted = false;
    let exchangeStartedAfterClose = false;
    const close = mock(() => {
      closeStarted = true;
      return new Promise<void>(() => {});
    });
    const exchangeCodeForTokens = mock(() => {
      exchangeStartedAfterClose = closeStarted;
      return Promise.resolve({
        accessToken: "access-token",
        refreshToken: "refresh-token",
        expiresIn: 3600,
      });
    });
    const authService = createMockAuthService({
      startCallbackServer: mock((port: number) =>
        Promise.resolve({
          port: port || 49152,
          result: Promise.resolve({
            type: "success" as const,
            code: "test-code",
            state: "test-state",
          }),
          close,
        }),
      ),
      exchangeCodeForTokens,
    });

    const loginPromise = loginFlow(
      { port: 8080 },
      {
        authService,
        authStorage: createMockAuthStorage(),
        browserService: createMockBrowserService(),
        mcpUrl,
      },
      silentLoginOutput,
    );
    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(exchangeCodeForTokens).toHaveBeenCalledTimes(1);
    expect(await loginPromise).toEqual({
      status: "success",
      message: "Logged in successfully.",
    });
    expect(close).toHaveBeenCalledTimes(1);
    expect(exchangeStartedAfterClose).toBe(true);
  });

  it("prints manual URL when browser opening fails", async () => {
    const writes: string[] = [];
    const browserService = createMockBrowserService({
      open: mock(() => Promise.reject(new Error("no display"))),
    });

    const result = await loginFlow(
      { port: 8080 },
      {
        authService: createMockAuthService(),
        authStorage: createMockAuthStorage(),
        browserService,
        mcpUrl,
      },
      { write: (message: string) => writes.push(message) },
    );

    expect(result.status).toBe("success");
    expect(writes).toContain(
      "Could not open browser automatically: no display\n",
    );
    expect(writes).toContain("If the browser did not open, open this URL:\n");
    expect(
      writes.some((message) =>
        message.startsWith("  https://accounts.githits.com/oauth/authorize?"),
      ),
    ).toBe(true);
  });

  it("reports callback failure without awaiting callback server shutdown", async () => {
    const close = mock(() => new Promise<void>(() => {}));
    const authStorage = createMockAuthStorage();
    const authService = createMockAuthService({
      startCallbackServer: mock((port: number) =>
        Promise.resolve({
          port: port || 49152,
          result: Promise.reject(new Error("callback failed")),
          close,
        }),
      ),
    });

    const result = await loginFlow(
      { port: 8080 },
      {
        authService,
        authStorage,
        browserService: createMockBrowserService(),
        mcpUrl,
      },
      silentLoginOutput,
    );

    expect(result.status).toBe("failed");
    expect(result.message).toBe("callback failed.");
    expect(close).toHaveBeenCalledTimes(1);
    expect(authStorage.clearActiveClient).not.toHaveBeenCalled();
  });

  it("returns actionable timeout without publishing the fresh client", async () => {
    const close = mock(() => new Promise<void>(() => {}));
    const authStorage = createMockAuthStorage();
    const authService = createMockAuthService({
      startCallbackServer: mock((port: number) =>
        Promise.resolve({
          port: port || 49152,
          result: new Promise<never>(() => {}),
          close,
        }),
      ),
    });

    const timeout = setTimeout;
    globalThis.setTimeout = ((callback: () => void) => {
      if (typeof callback === "function") callback();
      return 0 as unknown as ReturnType<typeof setTimeout>;
    }) as typeof setTimeout;

    try {
      const result = await loginFlow(
        { port: 8080 },
        {
          authService,
          authStorage,
          browserService: createMockBrowserService(),
          mcpUrl,
        },
        silentLoginOutput,
      );

      expect(result.status).toBe("failed");
      expect(result.message).toContain(
        "Authentication timed out after 5 minutes",
      );
      expect(result.message).toContain("Run the same command again");
      expect(result.recovery).toEqual({ kind: "expired" });
      expect(close).toHaveBeenCalledTimes(1);
      expect(authStorage.clearActiveClient).not.toHaveBeenCalled();
      expect(authStorage.saveAuthSession).not.toHaveBeenCalledWith(
        mcpUrl,
        expect.anything(),
        expect.anything(),
      );
    } finally {
      globalThis.setTimeout = timeout;
    }
  });

  it("does not clear reused client when forced login times out", async () => {
    const existingToken = createValidTokenData({
      expiresAt: new Date(Date.now() + 3600_000).toISOString(),
    });
    const close = mock(() => Promise.resolve());
    const authStorage = createMockAuthStorage({
      loadTokens: mock(() => Promise.resolve(existingToken)),
      loadClient: mock(() =>
        Promise.resolve({
          clientId: "existing-client",
          clientSecret: "existing-secret",
          redirectUri: "http://127.0.0.1:8080/callback",
          registeredAt: "2025-01-01T00:00:00Z",
        }),
      ),
    });
    const authService = createMockAuthService({
      startCallbackServer: mock((port: number) =>
        Promise.resolve({
          port: port || 49152,
          result: Promise.reject(new Error("callback failed")),
          close,
        }),
      ),
    });

    const result = await loginFlow(
      { force: true },
      {
        authService,
        authStorage,
        browserService: createMockBrowserService(),
        mcpUrl,
      },
      silentLoginOutput,
    );

    expect(result.status).toBe("failed");
    expect(authStorage.clearActiveClient).not.toHaveBeenCalledWith(mcpUrl);
  });

  it("does not clear stored client when changed-port login fails before saving", async () => {
    const existingToken = createValidTokenData({
      expiresAt: new Date(Date.now() + 3600_000).toISOString(),
    });
    const close = mock(() => Promise.resolve());
    const authStorage = createMockAuthStorage({
      loadTokens: mock(() => Promise.resolve(existingToken)),
      loadClient: mock(() =>
        Promise.resolve({
          clientId: "existing-client",
          clientSecret: "existing-secret",
          redirectUri: "http://127.0.0.1:8080/callback",
          registeredAt: "2025-01-01T00:00:00Z",
        }),
      ),
    });
    const authService = createMockAuthService({
      startCallbackServer: mock((port: number) =>
        Promise.resolve({
          port: port || 49152,
          result: Promise.reject(new Error("callback failed")),
          close,
        }),
      ),
    });

    const result = await loginFlow(
      { force: true, port: 9090 },
      {
        authService,
        authStorage,
        browserService: createMockBrowserService(),
        mcpUrl,
      },
      silentLoginOutput,
    );

    expect(result.status).toBe("failed");
    expect(authService.registerClient).toHaveBeenCalled();
    expect(authStorage.clearActiveClient).not.toHaveBeenCalledWith(mcpUrl);
  });

  it("does not open browser when callback server cannot start", async () => {
    const browserService = createMockBrowserService();
    const authService = createMockAuthService({
      startCallbackServer: mock(() =>
        Promise.reject(new Error("Permission denied")),
      ),
    });

    const result = await loginFlow(
      { port: 8080 },
      {
        authService,
        authStorage: createMockAuthStorage(),
        browserService,
        mcpUrl,
      },
      silentLoginOutput,
    );

    expect(result).toEqual({
      status: "failed",
      message: "Could not use port 8080 for sign-in: Permission denied",
      action:
        "Choose a different --port or omit it to let GitHits choose a free port.",
    });
    expect(authService.startCallbackServer).toHaveBeenCalledTimes(1);
    expect(authService.registerClient).not.toHaveBeenCalled();
    expect(browserService.open).not.toHaveBeenCalled();
  });

  it("returns already_authenticated when valid tokens exist", async () => {
    const consoleSpy = spyOn(console, "log").mockImplementation(() => {});

    const result = await loginFlow(
      {},
      {
        authService: createMockAuthService(),
        authStorage: createMockAuthStorage({
          loadTokens: mock(() =>
            Promise.resolve(
              createValidTokenData({
                expiresAt: new Date(Date.now() + 3600_000).toISOString(),
              }),
            ),
          ),
        }),
        browserService: createMockBrowserService(),
        mcpUrl,
      },
    );

    expect(result.status).toBe("already_authenticated");
    consoleSpy.mockRestore();
  });

  it("stays quiet when the silent reporter is used", async () => {
    const consoleSpy = spyOn(console, "log").mockImplementation(() => {});

    await loginFlow(
      { port: 8080 },
      {
        authService: createMockAuthService(),
        authStorage: createMockAuthStorage(),
        browserService: createMockBrowserService(),
        mcpUrl,
      },
      silentLoginOutput,
    );

    expect(consoleSpy).not.toHaveBeenCalled();
    consoleSpy.mockRestore();
  });

  for (const port of [
    -1,
    0,
    1.5,
    65_536,
    Number.NaN,
    Number.POSITIVE_INFINITY,
  ]) {
    it(`returns failed before authentication for programmatic port ${port}`, async () => {
      const authStorage = createMockAuthStorage();
      const authService = createMockAuthService();
      const result = await loginFlow(
        { port },
        {
          authService,
          authStorage,
          browserService: createMockBrowserService(),
          mcpUrl,
        },
        silentLoginOutput,
      );

      expect(result.status).toBe("failed");
      expect(result.message).toContain("Invalid port");
      expect(authStorage.loadTokens).not.toHaveBeenCalled();
      expect(authService.discoverEndpoints).not.toHaveBeenCalled();
    });
  }

  it("returns failed when token exchange throws", async () => {
    const consoleSpy = spyOn(console, "log").mockImplementation(() => {});

    const result = await loginFlow(
      { port: 8080 },
      {
        authService: createMockAuthService({
          exchangeCodeForTokens: mock(() =>
            Promise.reject(new Error("Token exchange failed")),
          ),
        }),
        authStorage: createMockAuthStorage(),
        browserService: createMockBrowserService(),
        mcpUrl,
      },
    );

    expect(result.status).toBe("failed");
    expect(result.message).toContain("Token exchange failed");
    consoleSpy.mockRestore();
  });
});

describe("login session recovery", () => {
  const mcpUrl = "http://127.0.0.1:8080";
  const forced = { force: true, browser: false, port: 8080 };

  it("preserves the existing session after a transient forced-login failure", async () => {
    const fixture = await createFileAuthFixture();
    const storage = fixture.storage();
    const tokens = createValidTokenData();
    try {
      await storage.saveAuthSession(mcpUrl, existingClient, tokens);
      const result = await loginFlow(
        forced,
        {
          authService: createMockAuthService({
            exchangeCodeForTokens: mock(async () => {
              throw new TokenExchangeError(503, '{"error":"invalid_client"}');
            }),
          }),
          authStorage: storage,
          browserService: createMockBrowserService(),
          mcpUrl,
        },
        silentLoginOutput,
      );

      expect(result.status).toBe("failed");
      expect(await storage.loadClient(mcpUrl)).toEqual(existingClient);
      expect(await storage.loadTokens(mcpUrl)).toEqual(tokens);
    } finally {
      await fixture.cleanup();
    }
  });

  for (const port of [8080, 8081]) {
    it(`keeps a successful login on port ${port} after an older exchange fails`, async () => {
      const fixture = await createFileAuthFixture();
      const older = fixture.storage();
      const newer = fixture.storage();
      const entered = Promise.withResolvers<void>();
      const finish = Promise.withResolvers<void>();
      let earlierAttempt: ReturnType<typeof loginFlow> | undefined;
      try {
        await older.saveAuthSession(
          mcpUrl,
          existingClient,
          createValidTokenData(),
        );
        earlierAttempt = loginFlow(
          forced,
          {
            authService: createMockAuthService({
              exchangeCodeForTokens: mock(async () => {
                entered.resolve();
                await finish.promise;
                throw new TokenExchangeError(401, '{"error":"invalid_client"}');
              }),
            }),
            authStorage: older,
            browserService: createMockBrowserService(),
            mcpUrl,
          },
          silentLoginOutput,
        );
        expect(
          await Promise.race([
            entered.promise.then(() => true),
            earlierAttempt.then(() => false),
          ]),
        ).toBe(true);
        const winner = await loginFlow(
          { ...forced, port },
          {
            authService: createMockAuthService({
              registerClient: mock(async () => ({
                clientId: "fixture-new-client",
                clientSecret: "fixture-new-secret",
              })),
              exchangeCodeForTokens: mock(async () => ({
                accessToken: "fixture-new-access",
                refreshToken: "fixture-new-refresh",
                expiresIn: 3600,
              })),
            }),
            authStorage: newer,
            browserService: createMockBrowserService(),
            mcpUrl,
          },
          silentLoginOutput,
        );
        expect(winner.status).toBe("success");
        expect((await newer.loadClient(mcpUrl))?.clientId).toBe(
          port === forced.port ? existingClient.clientId : "fixture-new-client",
        );
        const winningClient = await newer.loadClient(mcpUrl);
        const winningTokens = await newer.loadTokens(mcpUrl);

        finish.resolve();
        expect((await earlierAttempt).status).toBe("failed");
        expect(await newer.loadClient(mcpUrl)).toEqual(winningClient);
        expect(await newer.loadTokens(mcpUrl)).toEqual(winningTokens);
      } finally {
        finish.resolve();
        await earlierAttempt;
        await fixture.cleanup();
      }
    });
  }
});

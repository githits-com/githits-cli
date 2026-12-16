import { describe, expect, it, mock, spyOn } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  GrepServiceImpl,
  ListServiceImpl,
  ReadServiceImpl,
  ResolveTargetServiceImpl,
} from "@githits/core-internal";
import { createMcpCommandStartup } from "./commands/mcp.js";
import {
  clearAutoLoginAuthSessionMetadata,
  createAuthCommandDependencies,
  createAuthStatusDependencies,
  createContainer,
  createInitAuthDependencies,
  createLogoutCommandDependencies,
  loadAutoLoginAuthSessionMetadata,
  readStagedSignIn,
  recordAuthFingerprint,
} from "./container.js";
import { AuthConfigError } from "./services/auth-config.js";
import { BrowserServiceImpl } from "./services/browser-service.js";
import {
  createMockAuthStorage,
  createValidTokenData,
  defaultClientRegistration,
} from "./services/test-helpers.js";
import { refreshExpiredToken, TokenManager } from "./services/token-manager.js";
import { createCommandProgress } from "./shared/remote-progress.js";
import {
  flushTelemetry,
  resetTelemetryCollectorForTests,
} from "./shared/telemetry.js";

async function withAuthStorageEnv<T>(
  value: string | undefined,
  fn: () => Promise<T>,
): Promise<T> {
  const original = process.env.GITHITS_AUTH_STORAGE;
  if (value === undefined) delete process.env.GITHITS_AUTH_STORAGE;
  else process.env.GITHITS_AUTH_STORAGE = value;
  try {
    return await fn();
  } finally {
    if (original === undefined) delete process.env.GITHITS_AUTH_STORAGE;
    else process.env.GITHITS_AUTH_STORAGE = original;
  }
}

async function withApiToken<T>(
  value: string | undefined,
  fn: () => Promise<T>,
): Promise<T> {
  const original = process.env.GITHITS_API_TOKEN;
  if (value === undefined) delete process.env.GITHITS_API_TOKEN;
  else process.env.GITHITS_API_TOKEN = value;
  try {
    return await fn();
  } finally {
    if (original === undefined) delete process.env.GITHITS_API_TOKEN;
    else process.env.GITHITS_API_TOKEN = original;
  }
}

async function withEnvVars<T>(
  values: Record<string, string | undefined>,
  fn: () => Promise<T>,
): Promise<T> {
  const originals = new Map<string, string | undefined>();
  for (const [key, value] of Object.entries(values)) {
    originals.set(key, process.env[key]);
    if (value === undefined) unsetEnvVar(key);
    else process.env[key] = value;
  }
  try {
    return await fn();
  } finally {
    for (const [key, value] of originals) {
      if (value === undefined) unsetEnvVar(key);
      else process.env[key] = value;
    }
  }
}

function unsetEnvVar(key: string): void {
  const isWindowsProxyKey =
    process.platform === "win32" &&
    ["HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY"].includes(key.toUpperCase());
  if (isWindowsProxyKey) {
    // Bun 1.4 on Windows retains the deleted value through a differently-cased
    // process.env alias. Empty proxy values have the required unset semantics.
    process.env[key] = "";
  } else {
    delete process.env[key];
  }
}

async function withoutProxyEnv<T>(fn: () => Promise<T>): Promise<T> {
  const values: Record<string, string | undefined> = {
    HTTP_PROXY: undefined,
    HTTPS_PROXY: undefined,
    NO_PROXY: undefined,
    NODE_USE_ENV_PROXY: undefined,
    NODE_OPTIONS: undefined,
  };
  if (process.platform !== "win32") {
    values.http_proxy = undefined;
    values.https_proxy = undefined;
    values.no_proxy = undefined;
  }
  return withEnvVars(values, fn);
}

describe("container auth dependencies", () => {
  it("constructs logout dependencies despite malformed auth config", async () => {
    const xdgConfigHome = await mkdtemp(
      join(tmpdir(), "githits-logout-config-"),
    );
    const configDir = join(xdgConfigHome, "githits");
    await mkdir(configDir, { recursive: true });
    try {
      const configEnv =
        process.platform === "win32"
          ? { APPDATA: xdgConfigHome, XDG_CONFIG_HOME: undefined }
          : { XDG_CONFIG_HOME: xdgConfigHome, APPDATA: undefined };
      for (const [contents, envMode] of [
        ["[experimental\n", undefined],
        ['[auth]\nstorage = "invalid"\n', undefined],
        ['[auth]\nstorage = "file"\n', "invalid"],
      ] as const) {
        await writeFile(join(configDir, "config.toml"), contents);
        await withEnvVars(
          {
            ...configEnv,
            GITHITS_ENV: "prod",
            GITHITS_AUTH_STORAGE: envMode,
            GITHITS_API_TOKEN: undefined,
          },
          async () => {
            const deps = await createLogoutCommandDependencies();
            expect(deps.authStorage).toBeDefined();
            expect(deps.authDiagnostics).toBeDefined();
            expect(deps.mcpUrl).toBe("https://mcp.githits.com");
          },
        );
      }
    } finally {
      await rm(xdgConfigHome, { recursive: true, force: true });
    }
  });

  it("login/logout auth dependencies still honor auth storage config with env token set", async () => {
    await withApiToken("ghi-test", async () => {
      await withAuthStorageEnv("file", async () => {
        const deps = await createAuthCommandDependencies();
        expect(deps.envApiToken).toBe("ghi-test");
        expect(
          deps.authStorage.getStorageLocation().split(/[\\/]/).slice(-2),
        ).toEqual(["githits", "auth"]);
        const logout = await createLogoutCommandDependencies();
        expect(logout.authStorage.getStorageLocation()).toBe(
          deps.authStorage.getStorageLocation(),
        );
      });
    });
  });

  it.each([
    ["   ", "empty_override"],
    ["\nfixture", "invalid_override"],
    ["x\ny", "invalid_override"],
    ["fixture\n", "authenticated"],
    ["\u2603", "invalid_override"],
  ] as const)(
    "checks staged bearer header syntax (case %#)",
    async (value, expected) => {
      await withApiToken(value, async () => {
        await withAuthStorageEnv("invalid", async () => {
          expect(await readStagedSignIn()).toBe(expected);
        });
      });
    },
  );

  it("clears a stale auto-login hint when staged setup finds no stored session", async () => {
    const home = await mkdtemp(join(tmpdir(), "githits-staged-hint-"));
    const dir = join(home, "githits", "auth");
    try {
      await mkdir(dir, { recursive: true });
      const now = new Date().toISOString();
      const hint = { createdAt: now, updatedAt: now, expiresAt: null };
      await writeFile(
        join(dir, "metadata.json"),
        JSON.stringify({
          version: 1,
          sessions: {
            "https://mcp.githits.com": hint,
            "https://mcp-dev.githits.com": hint,
          },
        }),
      );
      await withEnvVars(
        {
          HOME: home,
          USERPROFILE: home,
          XDG_CONFIG_HOME: home,
          APPDATA: home,
          GITHITS_ENV: "prod",
          GITHITS_AUTH_STORAGE: "file",
          GITHITS_MCP_URL: undefined,
          GITHITS_API_TOKEN: undefined,
        },
        async () => {
          expect(await loadAutoLoginAuthSessionMetadata()).toEqual(hint);
          expect(await readStagedSignIn()).toBe("required");
          expect(await loadAutoLoginAuthSessionMetadata()).toBeNull();
          await withEnvVars({ GITHITS_ENV: "dev" }, async () => {
            expect(await loadAutoLoginAuthSessionMetadata()).toEqual(hint);
          });
        },
      );
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });

  it("auth status env-token path bypasses invalid auth storage config", async () => {
    await withApiToken("ghi-test", async () => {
      await withAuthStorageEnv("invalid", async () => {
        const deps = await createAuthStatusDependencies();
        expect(deps.envApiToken).toBe("ghi-test");
      });
    });
  });

  it("auth command dependencies defer proxy validation until network use", async () => {
    await withApiToken(undefined, async () => {
      await withAuthStorageEnv("file", async () => {
        await withEnvVars({ HTTP_PROXY: "not a proxy secret" }, async () => {
          const deps = await createAuthCommandDependencies();
          expect(deps.envApiToken).toBeUndefined();
        });
      });
    });
  });

  it("auth-only dependencies defer service URL validation until network use", async () => {
    await withAuthStorageEnv("file", async () => {
      await withEnvVars(
        {
          GITHITS_MCP_URL: "http://attacker.test",
          GITHITS_API_URL: "http://attacker.test",
        },
        async () => {
          const deps = await createAuthCommandDependencies();
          expect(deps.mcpUrl).toBe("http://attacker.test");
        },
      );
    });
  });

  it("defers invalid selectors on local auth paths and rejects discovery and refresh before fetch", async () => {
    const originalFetch = globalThis.fetch;
    const fetchFn = mock(() =>
      Promise.resolve(new Response("unexpected network")),
    );
    globalThis.fetch = fetchFn as unknown as typeof fetch;
    try {
      await withAuthStorageEnv("file", async () => {
        await withEnvVars(
          { GITHITS_ENV: "invalid", GITHITS_MCP_URL: undefined },
          async () => {
            for (const factory of [
              createAuthCommandDependencies,
              createAuthStatusDependencies,
            ]) {
              const deps = await factory();
              expect(deps.mcpUrl).toBe("https://mcp.githits.com");
              await expect(
                deps.authService.discoverEndpoints(deps.mcpUrl),
              ).rejects.toThrow("GITHITS_ENV");
              await expect(
                deps.authService.refreshAccessToken({
                  clientId: "test-client",
                  clientSecret: "test-secret",
                  refreshToken: "test-refresh",
                  tokenEndpoint: "https://accounts.example.test/oauth/token",
                }),
              ).rejects.toThrow("GITHITS_ENV");
              const expiredTokens = createValidTokenData({
                expiresAt: new Date(Date.now() - 60_000).toISOString(),
              });
              const storage = createMockAuthStorage({
                loadTokens: mock(() => Promise.resolve(expiredTokens)),
                loadClient: mock(() =>
                  Promise.resolve(defaultClientRegistration),
                ),
              });
              await expect(
                refreshExpiredToken(
                  deps.authService,
                  storage,
                  deps.mcpUrl,
                  deps.authDiagnostics,
                ),
              ).rejects.toThrow("GITHITS_ENV");
              expect(storage.loadClient).toHaveBeenCalled();
              expect(
                storage.clearActiveTokensIfUnchanged,
              ).not.toHaveBeenCalled();
            }
            expect((await createLogoutCommandDependencies()).mcpUrl).toBe(
              "https://mcp.githits.com",
            );
            expect(fetchFn).not.toHaveBeenCalled();
          },
        );
      });
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("auth status env-token path defers proxy validation for local status", async () => {
    await withApiToken("ghi-test", async () => {
      await withAuthStorageEnv("invalid", async () => {
        await withEnvVars({ HTTP_PROXY: "not a proxy secret" }, async () => {
          const deps = await createAuthStatusDependencies();
          expect(deps.envApiToken).toBe("ghi-test");
        });
      });
    });
  });

  it("auth command dependencies reject invalid auth storage config without env token", async () => {
    await withApiToken(undefined, async () => {
      await withAuthStorageEnv("invalid", async () => {
        await expect(createAuthCommandDependencies()).rejects.toThrow(
          AuthConfigError,
        );
      });
    });
  });
});

describe("createContainer", () => {
  it.each([
    ["prod", "prod-test-token"],
    ["dev", "dev-test-token"],
  ])(
    "selects %s credentials and isolates auto-login metadata",
    async (selector, expected) => {
      const storageRoot = await mkdtemp(join(tmpdir(), "githits-preset-auth-"));
      const authDir = join(storageRoot, "githits", "auth");
      await mkdir(authDir, { recursive: true });
      const createdAt = new Date().toISOString();
      const expiresAt = new Date(
        Date.now() + 24 * 60 * 60 * 1000,
      ).toISOString();
      const tokens = {
        "https://mcp.githits.com": {
          accessToken: "prod-test-token",
          refreshToken: "prod-test-refresh",
          createdAt,
          expiresAt,
        },
        "https://mcp-dev.githits.com": {
          accessToken: "dev-test-token",
          refreshToken: "dev-test-refresh",
          createdAt,
          expiresAt,
        },
      };
      const metadata = {
        "https://mcp.githits.com": {
          createdAt,
          expiresAt,
          updatedAt: createdAt,
        },
        "https://mcp-dev.githits.com": {
          createdAt,
          expiresAt: null,
          updatedAt: createdAt,
        },
      };
      await writeFile(
        join(authDir, "auth.json"),
        JSON.stringify({ version: 1, tokens }),
      );
      await writeFile(
        join(authDir, "metadata.json"),
        JSON.stringify({ version: 1, sessions: metadata }),
      );
      try {
        await withoutProxyEnv(async () =>
          withEnvVars(
            {
              XDG_CONFIG_HOME: storageRoot,
              APPDATA: storageRoot,
              HOME: storageRoot,
              USERPROFILE: storageRoot,
              GITHITS_AUTH_STORAGE: "file",
              GITHITS_API_TOKEN: undefined,
              GITHITS_MCP_URL: undefined,
              GITHITS_API_URL: undefined,
              GITHITS_CODE_NAV_URL: undefined,
              GITHITS_ENV: selector,
            },
            async () => {
              const deps = await createContainer();
              expect(deps.apiToken).toBe(expected);
              // Restore the distinct metadata fixture after token loads reconcile it.
              await writeFile(
                join(authDir, "metadata.json"),
                JSON.stringify({ version: 1, sessions: metadata }),
              );
              await withEnvVars({ GITHITS_ENV: "dev" }, async () => {
                expect(
                  (await loadAutoLoginAuthSessionMetadata())?.expiresAt,
                ).toBeNull();
                await clearAutoLoginAuthSessionMetadata();
                expect(await loadAutoLoginAuthSessionMetadata()).toBeNull();
              });
              await withEnvVars({ GITHITS_ENV: "prod" }, async () => {
                expect(
                  (await loadAutoLoginAuthSessionMetadata())?.expiresAt,
                ).toBe(expiresAt);
              });
              expect(
                JSON.parse(await readFile(join(authDir, "auth.json"), "utf8"))
                  .tokens,
              ).toEqual(tokens);
            },
          ),
        );
      } finally {
        await rm(storageRoot, { recursive: true, force: true });
      }
    },
    // The real Windows lock-owner probe has a 5s deadline; allow it to finish
    // and restore process.env before Bun advances to the next fixture.
    10_000,
  );

  it("selects dev endpoints while a single explicit override stays independent", async () => {
    await withoutProxyEnv(async () =>
      withEnvVars(
        {
          GITHITS_ENV: "dev",
          GITHITS_MCP_URL: undefined,
          GITHITS_API_URL: undefined,
          GITHITS_CODE_NAV_URL: "http://localhost:4000",
          GITHITS_API_TOKEN: "ghi-test",
        },
        async () => {
          const deps = await createContainer({ resolveStoredToken: false });
          expect(deps.mcpUrl).toBe("https://mcp-dev.githits.com");
          expect(deps.apiUrl).toBe("https://api-dev.githits.com");
          expect(deps.codeNavigationUrl).toBe("http://localhost:4000");
          expect((await createAuthCommandDependencies()).mcpUrl).toBe(
            deps.mcpUrl,
          );
          expect((await createAuthStatusDependencies()).mcpUrl).toBe(
            deps.mcpUrl,
          );
        },
      ),
    );
  });
  it.each([
    "ghi-test",
    `sk-githits-${"A".repeat(43)}`,
    `sk-githits-proj-${"A".repeat(43)}`,
    "future-format-token",
  ])(
    "constructs services using the unchanged environment token %s",
    async (token) => {
      await withoutProxyEnv(async () =>
        withApiToken(token, async () => {
          const deps = await createContainer({ resolveStoredToken: false });
          expect(deps.apiToken).toBe(token);
          expect(await deps.tokenProvider.getToken()).toBe(token);
          expect(await deps.tokenProvider.forceRefresh()).toBeUndefined();
          expect(deps.resolveTargetService).toBeInstanceOf(
            ResolveTargetServiceImpl,
          );
          expect(typeof deps.agenticAskService.ask).toBe("function");
          expect(deps.readService).toBeInstanceOf(ReadServiceImpl);
          expect(deps.listService).toBeInstanceOf(ListServiceImpl);
          expect(deps.grepService).toBeInstanceOf(GrepServiceImpl);
        }),
      );
    },
  );

  it("constructs private experimental services for stored-token auth", async () => {
    await withoutProxyEnv(async () =>
      withApiToken(undefined, async () =>
        withAuthStorageEnv("file", async () => {
          const deps = await createContainer({ resolveStoredToken: false });
          expect(deps.resolveTargetService).toBeInstanceOf(
            ResolveTargetServiceImpl,
          );
          expect(typeof deps.agenticAskService.ask).toBe("function");
          expect(deps.readService).toBeInstanceOf(ReadServiceImpl);
          expect(deps.listService).toBeInstanceOf(ListServiceImpl);
          expect(deps.grepService).toBeInstanceOf(GrepServiceImpl);
        }),
      ),
    );
  });

  it("observes Research dispatch and headers across progress fallback and rejected sign-in refresh", async () => {
    await withoutProxyEnv(async () =>
      withApiToken(undefined, async () => {
        const events: (string | number)[] = [];
        const responses = [
          new Response(null, {
            status: 400,
            headers: { "X-GitHits-Progress-Error": "rejected" },
          }),
          Response.json({ code: "AUTHENTICATION_REQUIRED" }, { status: 401 }),
          Response.json({ display_markdown: "Answer" }),
          Response.json({ code: "RATE_LIMITED" }, { status: 429 }),
        ];
        const original = globalThis.fetch;
        const get = spyOn(TokenManager.prototype, "getToken").mockResolvedValue(
          "old",
        );
        const refresh = spyOn(
          TokenManager.prototype,
          "forceRefresh",
        ).mockResolvedValue("fresh");
        globalThis.fetch = mock(async () =>
          responses.shift(),
        ) as unknown as typeof fetch;
        try {
          const { agenticAskService } = await createContainer({
            resolveStoredToken: false,
            onResearchAttempt: (event) =>
              events.push(typeof event === "string" ? event : event.status),
          });
          const rejected = mock(() => {});
          await agenticAskService.ask(
            { question: "How?" },
            { progress: { headers: {}, rejected } },
          );
          expect(rejected).toHaveBeenCalledWith("rejected");
          expect(refresh).toHaveBeenCalledTimes(1);
          await expect(
            agenticAskService.ask({ question: "How?" }),
          ).rejects.toMatchObject({ code: "RATE_LIMITED" });
          expect(events).toEqual([
            "dispatch",
            400,
            "dispatch",
            401,
            "refresh",
            "dispatch",
            200,
            "dispatch",
            429,
          ]);
        } finally {
          globalThis.fetch = original;
          get.mockRestore();
          refresh.mockRestore();
        }
      }),
    );
  });

  it("wires Agentic Ask to the API URL with the normal token and client identity", async () => {
    await withoutProxyEnv(async () =>
      withEnvVars(
        {
          GITHITS_API_TOKEN: "ghi-ask-test",
          GITHITS_API_URL: "https://api.githits.test",
        },
        async () => {
          const originalFetch = globalThis.fetch;
          let capturedUrl: string | undefined;
          let capturedInit: RequestInit | undefined;
          globalThis.fetch = mock(
            (url: string | URL | Request, init?: RequestInit) => {
              capturedUrl = String(url);
              capturedInit = init;
              return Promise.resolve(
                new Response(
                  JSON.stringify({
                    source_format: "cli",
                    tool_call_id: "018f47a6-7b32-7a1e-8f45-6a2d39c81720",
                    thread_id: "018f47a6-7b32-7b1e-8f45-6a2d39c81720",
                    answer_markdown: "Grounded answer.",
                    sources: [],
                  }),
                ),
              );
            },
          ) as unknown as typeof fetch;

          try {
            const deps = await createContainer({ resolveStoredToken: false });
            await deps.agenticAskService.ask({
              target: "npm:example",
              question: "How?",
            });

            expect(capturedUrl).toBe("https://api.githits.test/ask");
            expect(capturedInit?.headers).toMatchObject({
              Authorization: "Bearer ghi-ask-test",
              "x-githits-client-name": "githits-cli",
              "x-githits-client-version": expect.stringMatching(/^\S+$/),
            });
            expect(capturedInit?.signal).toBeInstanceOf(AbortSignal);
          } finally {
            globalThis.fetch = originalFetch;
          }
        },
      ),
    );
  });

  it.each([true, false])(
    "shares one provider recovery launch across local services (enabled=%s)",
    async (enabled) => {
      await withoutProxyEnv(async () =>
        withApiToken("ghi-test", async () => {
          const originalFetch = globalThis.fetch;
          const fetchFn = mock(async () =>
            Response.json(
              {
                code: "REAUTH_REQUIRED",
                reauth_url: "https://dev.githits.com/auth/reauth",
              },
              { status: 401 },
            ),
          );
          const open = spyOn(
            BrowserServiceImpl.prototype,
            "open",
          ).mockResolvedValue(undefined);
          globalThis.fetch = fetchFn as unknown as typeof fetch;
          try {
            const deps = await createContainer({
              resolveStoredToken: false,
              openProviderRecovery: enabled,
            });
            await expect(
              deps.githitsService.search({ query: "test" }),
            ).rejects.toMatchObject({ code: "REAUTH_REQUIRED" });
            await expect(
              deps.agenticAskService.ask({ question: "How?" }),
            ).rejects.toMatchObject({ code: "REAUTH_REQUIRED" });
            expect(fetchFn).toHaveBeenCalledTimes(2);
            expect(open).toHaveBeenCalledTimes(enabled ? 1 : 0);
          } finally {
            globalThis.fetch = originalFetch;
            open.mockRestore();
          }
        }),
      );
    },
  );

  it.each(["GITHITS_API_URL", "GITHITS_CODE_NAV_URL"])(
    "only direct requests validate %s before touching a saved sign-in",
    async (key) => {
      const home = await mkdtemp(join(tmpdir(), "githits-init-auth-"));
      const authDir = join(home, "githits", "auth");
      const originalFetch = globalThis.fetch;
      const fetchFn = mock(async () => {
        throw new Error("unexpected request");
      });
      globalThis.fetch = fetchFn as unknown as typeof fetch;
      try {
        const scope = "https://mcp.githits.com";
        const expired = createValidTokenData({
          createdAt: new Date(Date.now() - 7200_000).toISOString(),
          expiresAt: new Date(Date.now() - 60_000).toISOString(),
        });
        const session = JSON.stringify({
          version: 1,
          tokens: { [scope]: expired },
        });
        const client = JSON.stringify({
          version: 1,
          clients: { [scope]: defaultClientRegistration },
        });
        const metadata = JSON.stringify({
          version: 1,
          sessions: {
            [scope]: {
              createdAt: expired.createdAt,
              expiresAt: expired.expiresAt,
              updatedAt: expired.createdAt,
            },
          },
        });
        const authPath = join(authDir, "auth.json");
        const clientPath = join(authDir, "client.json");
        const hintPath = join(authDir, "metadata.json");
        await mkdir(authDir, { recursive: true });
        await writeFile(authPath, session);
        await writeFile(clientPath, client);
        await writeFile(hintPath, metadata);
        await withoutProxyEnv(() =>
          withEnvVars(
            {
              HOME: home,
              USERPROFILE: home,
              XDG_CONFIG_HOME: home,
              APPDATA: home,
              GITHITS_ENV: "prod",
              GITHITS_API_TOKEN: undefined,
              GITHITS_AUTH_STORAGE: "file",
              GITHITS_MCP_URL: undefined,
              GITHITS_API_URL: undefined,
              GITHITS_CODE_NAV_URL: undefined,
              [key]: "invalid",
            },
            async () => {
              await expect(createContainer()).rejects.toThrow(key);
              expect(fetchFn).not.toHaveBeenCalled();
              expect(await readFile(authPath, "utf8")).toBe(session);
              expect(await readFile(clientPath, "utf8")).toBe(client);
              expect(await readFile(hintPath, "utf8")).toBe(metadata);
              await rm(clientPath);
              await withEnvVars({ [key]: undefined }, async () => {
                await expect(createContainer()).rejects.toThrow(
                  "saved sign-in details are missing or unreadable",
                );
              });
              expect(await loadAutoLoginAuthSessionMetadata()).not.toBeNull();
              const setup = await createInitAuthDependencies({
                refreshFailureMode: "return-undefined",
              });
              expect(setup.hasValidToken).toBe(false);
              expect(await loadAutoLoginAuthSessionMetadata()).toBeNull();
              expect(fetchFn).not.toHaveBeenCalled();
            },
          ),
        );
      } finally {
        globalThis.fetch = originalFetch;
        await rm(home, { recursive: true, force: true });
      }
    },
    20_000,
  );

  it.each(["GITHITS_MCP_URL", "GITHITS_ENV"])(
    "terminal sign-in still checks %s",
    async (key) => {
      await withoutProxyEnv(() =>
        withEnvVars(
          { GITHITS_API_TOKEN: "fixture", [key]: "invalid" },
          async () => {
            await expect(createInitAuthDependencies()).rejects.toThrow(key);
          },
        ),
      );
    },
  );

  it("rejects insecure service URLs before constructing authenticated clients", async () => {
    await withEnvVars(
      {
        GITHITS_API_TOKEN: "ghi-test",
        GITHITS_API_URL: "http://attacker.test",
      },
      async () => {
        await expect(
          createContainer({ resolveStoredToken: false }),
        ).rejects.toThrow("GITHITS_API_URL");
      },
    );
  });

  it("threads explicit client telemetry into constructed services, including Ask", async () => {
    await withoutProxyEnv(async () =>
      withApiToken("ghi-test", async () => {
        const originalFetch = globalThis.fetch;
        let capturedHeaders: Record<string, string> | undefined;
        const fetchFn = mock((url: string, init?: RequestInit) => {
          capturedHeaders = init?.headers as Record<string, string>;
          return Promise.resolve(
            new Response(
              JSON.stringify(
                url.endsWith("/ask")
                  ? {
                      source_format: "mcp",
                      tool_call_id: "018f47a6-7b32-7a1e-8f45-6a2d39c81720",
                      thread_id: "018f47a6-7b32-7b1e-8f45-6a2d39c81720",
                      answer_markdown: "Grounded answer.",
                      sources: [],
                    }
                  : "# Example",
              ),
              {
                headers: { "Content-Type": "application/json" },
              },
            ),
          );
        });
        globalThis.fetch = fetchFn as unknown as typeof fetch;

        try {
          const deps = await createContainer({
            resolveStoredToken: false,
            clientName: "githits-cli/mcp",
            agentProvider: () => ({ name: "cursor", version: "1.0.0" }),
          });

          await deps.githitsService.search({ query: "test" });
          await deps.agenticAskService.ask({
            target: "npm:example",
            question: "How?",
            sourceFormat: "mcp",
          });

          expect(capturedHeaders?.Authorization).toBe("Bearer ghi-test");
          expect(capturedHeaders?.["User-Agent"]).toMatch(/^githits-cli\/\S+$/);
          expect(capturedHeaders?.["x-githits-client-name"]).toBe(
            "githits-cli/mcp",
          );
          expect(capturedHeaders?.["x-githits-client-version"]).toMatch(
            /^\S+$/,
          );
          expect(capturedHeaders?.["x-githits-agent"]).toBe("cursor/1.0.0");
          expect(capturedHeaders?.["x-githits-session-id"]).toMatch(
            /^[0-9a-f]{16}$/,
          );
        } finally {
          globalThis.fetch = originalFetch;
        }
      }),
    );
  });

  it.each(["githits-cli", "githits-cli/mcp"])(
    "shares tool API attribution with progress relay setup for %s",
    async (clientName) => {
      await withoutProxyEnv(() =>
        withApiToken("ghi-test", async () => {
          const relay = Promise.withResolvers<Headers>();
          const api = Promise.withResolvers<Headers>();
          const originalFetch = globalThis.fetch;
          globalThis.fetch = mock(async (url: string, init?: RequestInit) => {
            const headers = new Headers(init?.headers);
            if (url.endsWith("/progress/relays/renew")) {
              relay.resolve(headers);
              return new Response(null, { status: 503 });
            }
            api.resolve(headers);
            return Response.json("# Example");
          }) as unknown as typeof fetch;
          try {
            const { services, progress } =
              clientName === "githits-cli/mcp"
                ? await createMcpCommandStartup(
                    { experimentalTools: true },
                    { updateSkill: async () => {} },
                  )
                : await createContainer({ resolveStoredToken: false }).then(
                    (services) => ({
                      services,
                      progress: createCommandProgress(services, true),
                    }),
                  );
            try {
              await progress?.begin(() => {});
              await services.githitsService.search({ query: "test" });
              const [relayHeaders, apiHeaders] = await Promise.all([
                relay.promise,
                api.promise,
              ]);
              expect(relayHeaders.get("x-githits-client-name")).toBe(
                clientName,
              );
              const session = relayHeaders.get("x-githits-session-id");
              expect(session).toBeTruthy();
              expect(apiHeaders.get("x-githits-session-id")).toBe(session);
            } finally {
              progress?.close();
            }
          } finally {
            globalThis.fetch = originalFetch;
          }
        }),
      );
    },
  );

  it("scopes local MCP agent headers across overlapping tool calls", async () => {
    await withoutProxyEnv(async () =>
      withApiToken("ghi-test", async () => {
        const headers: (string | null)[] = [];
        const originalFetch = globalThis.fetch;
        const fetch = mock(async (_url: string, init?: RequestInit) => {
          headers.push(new Headers(init?.headers).get("x-githits-agent"));
          return new Response(JSON.stringify("# Example"), {
            headers: { "Content-Type": "application/json" },
          });
        });
        globalThis.fetch = fetch as unknown as typeof globalThis.fetch;
        try {
          const startup = await createMcpCommandStartup(
            { experimentalTools: true },
            { updateSkill: async () => {} },
          );
          const search = async () => {
            await startup.services.githitsService.search({ query: "test" });
            return { content: [] };
          };
          await search();
          const releaseFirst = Promise.withResolvers<void>();
          const first = startup.traceTool(
            "get_example",
            async () => {
              await releaseFirst.promise;
              return search();
            },
            { name: " first-client ", version: " 0.1.0 " },
          );
          try {
            await startup.traceTool("get_example", search, {
              name: " second-client ",
              version: " ",
            });
          } finally {
            releaseFirst.resolve();
          }
          await first;
          await search();
          expect(headers).toHaveLength(4);
          expect(headers.slice(1, 3)).toEqual([
            "second-client",
            "first-client/0.1.0",
          ]);
          expect(headers.at(-1)).toBe(headers[0]);
        } finally {
          globalThis.fetch = originalFetch;
        }
      }),
    );
  });

  it("routes container-built service spans through the shared collector", async () => {
    const writes: string[] = [];
    resetTelemetryCollectorForTests({
      env: { GITHITS_TELEMETRY: "1" },
      now: () => 0,
      write: (text) => writes.push(text),
    });

    try {
      await withoutProxyEnv(async () =>
        withApiToken("ghi-test", async () => {
          const originalFetch = globalThis.fetch;
          globalThis.fetch = mock(() =>
            Promise.resolve(new Response("# Example")),
          ) as unknown as typeof fetch;

          try {
            const deps = await createContainer({ resolveStoredToken: false });
            await deps.githitsService.search({ query: "test" });
          } finally {
            globalThis.fetch = originalFetch;
          }
        }),
      );

      flushTelemetry(0);
      const report = writes.join("");
      expect(report).toContain("container.create");
      expect(report).toContain("githits.search.request");
    } finally {
      resetTelemetryCollectorForTests({ env: {} });
    }
  });

  describe("recordAuthFingerprint", () => {
    it("records mode and env presence as booleans, never raw values", () => {
      const writes: string[] = [];
      resetTelemetryCollectorForTests({
        env: { GITHITS_TELEMETRY: "1" },
        now: () => 0,
        write: (text) => writes.push(text),
      });

      recordAuthFingerprint("file", {
        HOME: "/home/secret-user",
        XDG_CONFIG_HOME: "/home/secret-user/.config",
      } as NodeJS.ProcessEnv);
      flushTelemetry(0);

      const report = writes.join("");
      expect(report).toContain("auth.fingerprint");
      expect(report).toContain("mode=file");
      expect(report).toContain("homeSet=true");
      expect(report).toContain("xdgConfigHomeSet=true");
      expect(report).toContain("appDataSet=false");
      // Privacy: env values must never reach telemetry output.
      expect(report).not.toContain("secret-user");
      resetTelemetryCollectorForTests({ env: {} });
    });
  });
});

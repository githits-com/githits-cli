import { describe, expect, it, mock } from "bun:test";
import { AuthStorageImpl } from "./auth-storage.js";
import type { InactiveKeychainCleanup } from "./keychain-auth-storage.js";
import {
  KeychainReadTimeoutError,
  KeychainUnavailableError,
} from "./keyring-service.js";
import {
  logoutKeychainError,
  MigratingAuthStorage,
} from "./migrating-auth-storage.js";
import { AuthStoragePolicyError } from "./mode-aware-file-auth-storage.js";
import {
  createMockAuthStorage,
  createMockFileSystemService,
  createValidTokenData,
  defaultClientRegistration,
} from "./test-helpers.js";

describe("MigratingAuthStorage", () => {
  const BASE_URL = "https://mcp.githits.com";

  it.each([
    [
      "linux",
      "Couldn't access platform storage: PermissionDenied",
      "Start your keychain service",
    ],
    [
      "linux",
      "Entry is matched by 2 credentials: private-sentinel",
      "more than one GitHits entry",
    ],
    ["linux", "private-sentinel", "Unlock the keychain or allow access"],
    ["darwin", "private-sentinel", "macOS Keychain"],
    ["win32", "private-sentinel", "Windows Credential Manager"],
  ] as const)("gives safe %s logout guidance for %s", (os, reason, advice) => {
    const failure = new KeychainUnavailableError(
      "private-sentinel",
      new Error(reason),
    );
    const problem = logoutKeychainError(os, failure);
    expect(problem.message).toContain(advice);
    expect(problem.message).not.toContain("private-sentinel");
  });

  it("cleans up a file-mode login probe without requiring valid legacy documents", async () => {
    const fs = createMockFileSystemService({
      exists: mock(async () => true),
      readFile: mock(async () => "{truncated"),
    });
    const file = createMockAuthStorage();
    const legacy = new AuthStorageImpl(fs, "/test/legacy");
    const storage = new MigratingAuthStorage(
      createMockAuthStorage(),
      file,
      legacy,
      "file",
    );
    const probe = `${BASE_URL}/__githits_storage_probe__`;
    await storage.saveAuthSession(
      probe,
      defaultClientRegistration,
      createValidTokenData(),
    );
    await expect(storage.clearAuthSession(probe)).resolves.toBeUndefined();
    expect(file.clearAuthSession).toHaveBeenCalledWith(probe);
    await expect(
      storage.clearAuthSession(BASE_URL, { confirmPlaintextRemoval: true }),
    ).rejects.toThrow(/legacy\/auth.json.*valid and writable/);
    expect(fs.atomicWriteFile).not.toHaveBeenCalled();
    expect(fs.deleteFile).not.toHaveBeenCalled();
  });

  it("requires load locking for both active storage modes", () => {
    const primary = createMockAuthStorage();
    const file = createMockAuthStorage();
    const legacy = createMockAuthStorage();

    expect(
      new MigratingAuthStorage(primary, file, legacy, "keychain").loadLock,
    ).toBe(process.platform === "win32" ? "required" : "preferred");
    expect(
      new MigratingAuthStorage(primary, file, legacy, "file").loadLock,
    ).toBe("required");
  });

  it("keychain mode returns from keychain first", async () => {
    const token = createValidTokenData();
    const primary = createMockAuthStorage({
      loadTokens: mock(() => Promise.resolve(token)),
    });
    const file = createMockAuthStorage();
    const legacy = createMockAuthStorage();
    const storage = new MigratingAuthStorage(primary, file, legacy, "keychain");

    await expect(storage.loadTokens(BASE_URL)).resolves.toEqual(token);
    expect(file.loadTokens).not.toHaveBeenCalled();
    expect(legacy.loadTokens).not.toHaveBeenCalled();
  });

  it("records metadata when keychain mode reads keychain tokens", async () => {
    const token = createValidTokenData();
    const primary = createMockAuthStorage({
      loadTokens: mock(() => Promise.resolve(token)),
    });
    const metadata = {
      load: mock(() => Promise.resolve(null)),
      saveFromTokens: mock(() => Promise.resolve()),
      clear: mock(() => Promise.resolve()),
    };
    const storage = new MigratingAuthStorage(
      primary,
      createMockAuthStorage(),
      createMockAuthStorage(),
      "keychain",
      "test-config.toml",
      () => {},
      metadata,
    );

    await expect(storage.loadTokens(BASE_URL)).resolves.toEqual(token);
    expect(metadata.saveFromTokens).toHaveBeenCalledWith(BASE_URL, token);
  });

  it.each(["clearTokens", "clearClient", "clearAuthSession"] as const)(
    "%s treats an inactive keychain timeout as best effort",
    async (operation) => {
      const timeout = new KeychainReadTimeoutError();
      const primary = createMockAuthStorage({
        [operation]: mock(async () => {
          throw timeout;
        }),
      });
      const file = createMockAuthStorage();
      const legacy = createMockAuthStorage();
      const activeKeychain = new MigratingAuthStorage(
        primary,
        file,
        legacy,
        "keychain",
      );
      await expect(activeKeychain[operation](BASE_URL)).rejects.toBe(timeout);
      expect(file[operation]).toHaveBeenCalledTimes(1);
      expect(legacy[operation]).toHaveBeenCalledTimes(1);

      const activeFile = new MigratingAuthStorage(
        primary,
        file,
        legacy,
        "file",
      );
      await expect(activeFile[operation](BASE_URL)).resolves.toBeUndefined();
      expect(primary[operation]).toHaveBeenCalledTimes(2);
      expect(file[operation]).toHaveBeenCalledTimes(2);
      expect(legacy[operation]).toHaveBeenCalledTimes(2);
    },
  );

  it.each(["clearTokens", "clearClient", "clearAuthSession"] as const)(
    "%s surfaces file cleanup failure despite an inactive keychain timeout",
    async (operation) => {
      const denied = new Error("fixture file access denied");
      const primary = createMockAuthStorage({
        [operation]: mock(async () => {
          throw new KeychainReadTimeoutError();
        }),
      });
      const file = createMockAuthStorage({
        [operation]: mock(async () => {
          throw denied;
        }),
      });
      const legacy = createMockAuthStorage();
      const storage = new MigratingAuthStorage(primary, file, legacy, "file");
      await expect(storage[operation](BASE_URL)).rejects.toBe(denied);
      expect(legacy[operation]).toHaveBeenCalledWith(BASE_URL);
    },
  );

  it("clears metadata when clearing auth session", async () => {
    const metadata = {
      load: mock(() => Promise.resolve(null)),
      saveFromTokens: mock(() => Promise.resolve()),
      clear: mock(() => Promise.resolve()),
    };
    const storage = new MigratingAuthStorage(
      createMockAuthStorage(),
      createMockAuthStorage(),
      createMockAuthStorage(),
      "keychain",
      "test-config.toml",
      () => {},
      metadata,
    );

    await storage.clearAuthSession(BASE_URL);

    expect(metadata.clear).toHaveBeenCalledWith(BASE_URL);
  });

  it("keychain mode ignores file tokens instead of migrating across storage modes", async () => {
    const token = createValidTokenData();
    const primary = createMockAuthStorage();
    const file = createMockAuthStorage({
      loadTokens: mock(() => Promise.resolve(token)),
    });
    const legacy = createMockAuthStorage();
    const storage = new MigratingAuthStorage(primary, file, legacy, "keychain");

    await expect(storage.loadTokens(BASE_URL)).resolves.toBeNull();
    expect(file.loadTokens).not.toHaveBeenCalled();
    expect(primary.saveTokens).not.toHaveBeenCalled();
    expect(file.clearTokens).not.toHaveBeenCalled();
    expect(legacy.clearTokens).not.toHaveBeenCalled();
  });

  it("keychain mode does not touch file metadata when file tokens exist", async () => {
    const token = createValidTokenData();
    const primary = createMockAuthStorage();
    const file = createMockAuthStorage({
      loadTokens: mock(() => Promise.resolve(token)),
    });
    const legacy = createMockAuthStorage();
    const metadata = {
      load: mock(() => Promise.resolve(null)),
      saveFromTokens: mock(() => Promise.resolve()),
      clear: mock(() => Promise.resolve()),
    };
    const storage = new MigratingAuthStorage(
      primary,
      file,
      legacy,
      "keychain",
      "test-config.toml",
      () => {},
      metadata,
    );

    await expect(storage.loadTokens(BASE_URL)).resolves.toBeNull();

    expect(file.loadTokens).not.toHaveBeenCalled();
    expect(primary.saveTokens).not.toHaveBeenCalled();
    expect(file.clearTokens).not.toHaveBeenCalled();
    expect(metadata.clear).not.toHaveBeenCalled();
    expect(metadata.saveFromTokens).not.toHaveBeenCalled();
  });

  it.each([
    "https://mcp.example.test:443",
    "https://mcp.example.test?tenant=fixture",
  ])(
    "does not direct manual cleanup to another account for %s",
    async (url) => {
      const onWarning = mock((_warning: string): void => {});
      const storage = new MigratingAuthStorage(
        createMockAuthStorage(),
        createMockAuthStorage(),
        createMockAuthStorage(),
        "file",
        undefined,
        onWarning,
        undefined,
        [],
        async (): Promise<InactiveKeychainCleanup> => ({
          prompts: [],
          duplicates: ["v1:tokens:"],
        }),
      );
      await storage.clearAuthSession(url, { confirmPlaintextRemoval: true });
      const warning = onWarning.mock.lastCall?.[0];
      expect(warning).toContain("GITHITS_MCP_URL");
      expect(warning).toContain("keyring:v1:tokens:<server>@githits");
      expect(warning).not.toContain("mcp.example.test");
      expect(warning).not.toContain("tenant=fixture");
    },
  );

  it("uses inactive keychain cleanup only for confirmed file-mode logout", async () => {
    const primary = createMockAuthStorage();
    const file = createMockAuthStorage();
    const legacy = createMockAuthStorage();
    const onWarning = mock((_warning: string): void => {});
    const options = { confirmPlaintextRemoval: true } as const;
    const clearInactiveKeychain = mock(
      async (): Promise<InactiveKeychainCleanup> => {
        expect(file.clearAuthSession).toHaveBeenLastCalledWith(
          BASE_URL,
          options,
        );
        expect(legacy.clearAuthSession).toHaveBeenLastCalledWith(
          BASE_URL,
          options,
        );
        return {
          prompts: ["v1:tokens:"],
          duplicates: ["v1:client:"],
        };
      },
    );
    const storage = new MigratingAuthStorage(
      primary,
      file,
      legacy,
      "file",
      undefined,
      onWarning,
      undefined,
      [],
      clearInactiveKeychain,
    );

    await storage.clearAuthSession(`${BASE_URL}/__githits_storage_probe__`);
    expect(primary.clearAuthSession).toHaveBeenCalledTimes(1);
    expect(clearInactiveKeychain).not.toHaveBeenCalled();

    await storage.clearAuthSession(BASE_URL, options);
    expect(primary.clearAuthSession).toHaveBeenCalledTimes(1);
    expect(clearInactiveKeychain).toHaveBeenCalledWith(BASE_URL);
    expect(onWarning).toHaveBeenCalledTimes(2);
    expect(onWarning.mock.calls[0]?.[0]).toContain(
      `keyring:v1:client:${BASE_URL}@githits`,
    );
    expect(onWarning.mock.lastCall?.[0]).toContain(
      "\n  GITHITS_AUTH_STORAGE=keychain githits logout",
    );
  });

  it("keychain mode ignores legacy plaintext tokens instead of migrating across storage modes", async () => {
    const token = createValidTokenData();
    const primary = createMockAuthStorage();
    const file = createMockAuthStorage();
    const legacy = createMockAuthStorage({
      loadTokens: mock(() => Promise.resolve(token)),
    });
    const storage = new MigratingAuthStorage(primary, file, legacy, "keychain");

    await expect(storage.loadTokens(BASE_URL)).resolves.toBeNull();
    expect(legacy.loadTokens).not.toHaveBeenCalled();
    expect(primary.saveTokens).not.toHaveBeenCalled();
    expect(legacy.clearTokens).not.toHaveBeenCalled();
  });

  it("keychain mode exposes unavailable token storage without falling back to plaintext", async () => {
    const token = createValidTokenData();
    const primary = createMockAuthStorage({
      loadTokens: mock(() =>
        Promise.reject(new KeychainUnavailableError("keychain locked")),
      ),
    });
    const file = createMockAuthStorage({
      loadTokens: mock(() => Promise.resolve(token)),
    });
    const legacy = createMockAuthStorage({
      loadTokens: mock(() => Promise.resolve(token)),
    });
    const storage = new MigratingAuthStorage(
      primary,
      file,
      legacy,
      "keychain",
      "/home/test/.config/githits/config.toml",
    );

    await expect(storage.loadTokens(BASE_URL)).rejects.toBeInstanceOf(
      AuthStoragePolicyError,
    );
    await expect(storage.loadTokens(BASE_URL)).rejects.toMatchObject({
      keychainSettingsPath: "/home/test/.config/githits/config.toml",
    });
    await expect(storage.loadTokens(BASE_URL)).rejects.toThrow(
      /System keychain is unavailable/,
    );
    expect(file.loadTokens).not.toHaveBeenCalled();
    expect(legacy.loadTokens).not.toHaveBeenCalled();
    expect(file.clearTokens).not.toHaveBeenCalled();
    expect(legacy.clearTokens).not.toHaveBeenCalled();
  });

  it("keychain mode save fails instead of writing plaintext when keychain is unavailable", async () => {
    const token = createValidTokenData();
    const primary = createMockAuthStorage({
      saveTokens: mock(() =>
        Promise.reject(new KeychainUnavailableError("keychain locked")),
      ),
    });
    const file = createMockAuthStorage();
    const storage = new MigratingAuthStorage(
      primary,
      file,
      createMockAuthStorage(),
      "keychain",
      "/home/test/.config/githits/config.toml",
    );

    await expect(storage.saveTokens(BASE_URL, token)).rejects.toThrow(
      AuthStoragePolicyError,
    );
    await expect(storage.saveTokens(BASE_URL, token)).rejects.toThrow(
      /Warning: file storage is plaintext/,
    );
    await expect(storage.saveTokens(BASE_URL, token)).rejects.toThrow(
      /\[auth\]\n {5}storage = "file"/,
    );
    await expect(storage.saveTokens(BASE_URL, token)).rejects.toThrow(
      /\/home\/test\/\.config\/githits\/config\.toml/,
    );
    expect(file.saveTokens).not.toHaveBeenCalled();
  });

  it("file mode writes only to new file storage", async () => {
    const token = createValidTokenData();
    const primary = createMockAuthStorage();
    const file = createMockAuthStorage();
    const storage = new MigratingAuthStorage(
      primary,
      file,
      createMockAuthStorage(),
      "file",
    );

    await storage.saveTokens(BASE_URL, token);
    expect(file.saveTokens).toHaveBeenCalledWith(BASE_URL, token);
    expect(primary.saveTokens).not.toHaveBeenCalled();
  });

  it("file mode migrates legacy tokens into new file storage", async () => {
    const token = createValidTokenData();
    const file = createMockAuthStorage();
    const legacy = createMockAuthStorage({
      loadTokens: mock(() => Promise.resolve(token)),
    });
    const storage = new MigratingAuthStorage(
      createMockAuthStorage(),
      file,
      legacy,
      "file",
    );

    await expect(storage.loadTokens(BASE_URL)).resolves.toEqual(token);
    expect(file.saveTokens).toHaveBeenCalledWith(BASE_URL, token);
    expect(legacy.clearTokens).toHaveBeenCalledWith(BASE_URL);
  });

  it("file mode chooses newer legacy tokens when both plaintext stores exist", async () => {
    const older = createValidTokenData({ createdAt: "2025-01-01T00:00:00Z" });
    const newer = createValidTokenData({ createdAt: "2025-02-01T00:00:00Z" });
    const file = createMockAuthStorage({
      loadTokens: mock(() => Promise.resolve(older)),
    });
    const legacy = createMockAuthStorage({
      loadTokens: mock(() => Promise.resolve(newer)),
    });
    const storage = new MigratingAuthStorage(
      createMockAuthStorage(),
      file,
      legacy,
      "file",
    );

    await expect(storage.loadTokens(BASE_URL)).resolves.toEqual(newer);
    expect(file.saveTokens).toHaveBeenCalledWith(BASE_URL, newer);
    expect(legacy.clearTokens).toHaveBeenCalledWith(BASE_URL);
  });

  it("file mode keeps newer file tokens when legacy is older", async () => {
    const newer = createValidTokenData({ createdAt: "2025-02-01T00:00:00Z" });
    const older = createValidTokenData({ createdAt: "2025-01-01T00:00:00Z" });
    const file = createMockAuthStorage({
      loadTokens: mock(() => Promise.resolve(newer)),
    });
    const legacy = createMockAuthStorage({
      loadTokens: mock(() => Promise.resolve(older)),
    });
    const storage = new MigratingAuthStorage(
      createMockAuthStorage(),
      file,
      legacy,
      "file",
    );

    await expect(storage.loadTokens(BASE_URL)).resolves.toEqual(newer);
    expect(file.saveTokens).not.toHaveBeenCalled();
    expect(legacy.clearTokens).not.toHaveBeenCalled();
  });

  it("re-persists tied canonical tokens before clearing all legacy copies", async () => {
    const events: string[] = [];
    const canonical = createValidTokenData({
      accessToken: "canonical-token",
      createdAt: "2025-01-01T00:00:00Z",
    });
    const file = createMockAuthStorage({
      loadTokens: mock(() => Promise.resolve(canonical)),
      saveTokens: mock(() => {
        events.push("canonical-save");
        return Promise.resolve();
      }),
    });
    const additionalLegacy = createMockAuthStorage({
      loadTokens: mock(() =>
        Promise.resolve(
          createValidTokenData({
            accessToken: "additional-legacy-token",
            createdAt: canonical.createdAt,
          }),
        ),
      ),
      clearTokens: mock(() => {
        events.push("additional-legacy-clear");
        return Promise.reject(new Error("cleanup failed"));
      }),
    });
    const legacy = createMockAuthStorage({
      loadTokens: mock(() =>
        Promise.resolve(
          createValidTokenData({
            accessToken: "legacy-token",
            createdAt: canonical.createdAt,
          }),
        ),
      ),
      clearTokens: mock(() => {
        events.push("legacy-clear");
        return Promise.resolve();
      }),
    });
    const warning = mock(() => {});
    const storage = new MigratingAuthStorage(
      createMockAuthStorage(),
      file,
      legacy,
      "file",
      "test-config.toml",
      warning,
      undefined,
      [additionalLegacy],
    );

    await expect(storage.loadTokens(BASE_URL)).resolves.toEqual(canonical);
    expect(events).toEqual([
      "canonical-save",
      "additional-legacy-clear",
      "legacy-clear",
    ]);
    expect(file.saveTokens).toHaveBeenCalledWith(BASE_URL, canonical);
    expect(warning).not.toHaveBeenCalled();
  });

  it("reconciles invalid token timestamps through the canonical file", async () => {
    const canonical = createValidTokenData({
      accessToken: "canonical-token",
      createdAt: "not-a-date",
    });
    const file = createMockAuthStorage({
      loadTokens: mock(() => Promise.resolve(canonical)),
    });
    const legacy = createMockAuthStorage({
      loadTokens: mock(() =>
        Promise.resolve(
          createValidTokenData({
            accessToken: "legacy-token",
            createdAt: "also-not-a-date",
          }),
        ),
      ),
    });
    const storage = new MigratingAuthStorage(
      createMockAuthStorage(),
      file,
      legacy,
      "file",
    );

    await expect(storage.loadTokens(BASE_URL)).resolves.toEqual(canonical);
    expect(file.saveTokens).toHaveBeenCalledWith(BASE_URL, canonical);
    expect(legacy.clearTokens).toHaveBeenCalledWith(BASE_URL);
  });

  it("leaves legacy tokens untouched when canonical reconciliation fails", async () => {
    const canonical = createValidTokenData({
      createdAt: "2025-01-01T00:00:00Z",
    });
    const file = createMockAuthStorage({
      loadTokens: mock(() => Promise.resolve(canonical)),
      saveTokens: mock(() => Promise.reject(new Error("save failed"))),
    });
    const legacy = createMockAuthStorage({
      loadTokens: mock(() =>
        Promise.resolve(
          createValidTokenData({ createdAt: canonical.createdAt }),
        ),
      ),
    });
    const storage = new MigratingAuthStorage(
      createMockAuthStorage(),
      file,
      legacy,
      "file",
    );

    await expect(storage.loadTokens(BASE_URL)).rejects.toThrow("save failed");
    expect(legacy.clearTokens).not.toHaveBeenCalled();
  });

  it("file mode ignores keychain tokens instead of exporting across storage modes", async () => {
    const token = createValidTokenData();
    const primary = createMockAuthStorage({
      loadTokens: mock(() => Promise.resolve(token)),
    });
    const file = createMockAuthStorage();
    const legacy = createMockAuthStorage();
    const warning = mock(() => {});
    const storage = new MigratingAuthStorage(
      primary,
      file,
      legacy,
      "file",
      "test-config.toml",
      warning,
    );

    await expect(storage.loadTokens(BASE_URL)).resolves.toBeNull();
    expect(primary.loadTokens).not.toHaveBeenCalled();
    expect(file.saveTokens).not.toHaveBeenCalled();
    expect(warning).not.toHaveBeenCalled();
  });

  it("keychain mode does not inspect plaintext candidates", async () => {
    const older = createValidTokenData({ createdAt: "2025-01-01T00:00:00Z" });
    const newer = createValidTokenData({ createdAt: "2025-02-01T00:00:00Z" });
    const primary = createMockAuthStorage();
    const file = createMockAuthStorage({
      loadTokens: mock(() => Promise.resolve(older)),
    });
    const legacy = createMockAuthStorage({
      loadTokens: mock(() => Promise.resolve(newer)),
    });
    const storage = new MigratingAuthStorage(primary, file, legacy, "keychain");

    await expect(storage.loadTokens(BASE_URL)).resolves.toBeNull();
    expect(file.loadTokens).not.toHaveBeenCalled();
    expect(legacy.loadTokens).not.toHaveBeenCalled();
    expect(primary.saveTokens).not.toHaveBeenCalled();
    expect(legacy.clearTokens).not.toHaveBeenCalled();
    expect(file.clearTokens).not.toHaveBeenCalled();
  });

  it("keychain mode does not warn about ambiguous plaintext entries", async () => {
    const token = createValidTokenData({ createdAt: "2025-01-01T00:00:00Z" });
    const primary = createMockAuthStorage();
    const file = createMockAuthStorage({
      loadTokens: mock(() => Promise.resolve(token)),
    });
    const legacy = createMockAuthStorage({
      loadTokens: mock(() =>
        Promise.resolve(createValidTokenData({ createdAt: token.createdAt })),
      ),
    });
    const warning = mock(() => {});
    const storage = new MigratingAuthStorage(
      primary,
      file,
      legacy,
      "keychain",
      "test-config.toml",
      warning,
    );

    await expect(storage.loadTokens(BASE_URL)).resolves.toBeNull();
    expect(file.loadTokens).not.toHaveBeenCalled();
    expect(legacy.loadTokens).not.toHaveBeenCalled();
    expect(file.clearTokens).not.toHaveBeenCalled();
    expect(legacy.clearTokens).not.toHaveBeenCalled();
    expect(warning).not.toHaveBeenCalled();
  });

  it("does not migrate when only legacy stores have ambiguous timestamps", async () => {
    const token = createValidTokenData({ createdAt: "not-a-date" });
    const additionalLegacy = createMockAuthStorage({
      loadTokens: mock(() => Promise.resolve(token)),
    });
    const legacy = createMockAuthStorage({
      loadTokens: mock(() =>
        Promise.resolve(
          createValidTokenData({
            accessToken: "other-token",
            createdAt: "also-not-a-date",
          }),
        ),
      ),
    });
    const warning = mock(() => {});
    const file = createMockAuthStorage();
    const storage = new MigratingAuthStorage(
      createMockAuthStorage(),
      file,
      legacy,
      "file",
      "test-config.toml",
      warning,
      undefined,
      [additionalLegacy],
    );

    await expect(storage.loadTokens(BASE_URL)).resolves.toBeNull();
    expect(file.saveTokens).not.toHaveBeenCalled();
    expect(additionalLegacy.clearTokens).not.toHaveBeenCalled();
    expect(legacy.clearTokens).not.toHaveBeenCalled();
    expect(warning).toHaveBeenCalledTimes(1);
  });

  it("clears all legacy stores during logout", async () => {
    const additionalLegacy = createMockAuthStorage();
    const legacy = createMockAuthStorage();
    const storage = new MigratingAuthStorage(
      createMockAuthStorage(),
      createMockAuthStorage(),
      legacy,
      "keychain",
      "test-config.toml",
      () => {},
      undefined,
      [additionalLegacy],
    );

    await storage.clearAuthSession(BASE_URL);

    expect(additionalLegacy.clearAuthSession).toHaveBeenCalledWith(BASE_URL);
    expect(legacy.clearAuthSession).toHaveBeenCalledWith(BASE_URL);
  });

  it("keychain mode ignores plaintext clients instead of migrating across storage modes", async () => {
    const older = {
      ...defaultClientRegistration,
      registeredAt: "2025-01-01T00:00:00Z",
    };
    const newer = {
      ...defaultClientRegistration,
      clientId: "newer-client",
      registeredAt: "2025-02-01T00:00:00Z",
    };
    const primary = createMockAuthStorage();
    const file = createMockAuthStorage({
      loadClient: mock(() => Promise.resolve(older)),
    });
    const legacy = createMockAuthStorage({
      loadClient: mock(() => Promise.resolve(newer)),
    });
    const storage = new MigratingAuthStorage(primary, file, legacy, "keychain");

    await expect(storage.loadClient(BASE_URL)).resolves.toBeNull();
    expect(file.loadClient).not.toHaveBeenCalled();
    expect(legacy.loadClient).not.toHaveBeenCalled();
    expect(primary.saveClient).not.toHaveBeenCalled();
    expect(file.clearClient).not.toHaveBeenCalled();
    expect(legacy.clearClient).not.toHaveBeenCalled();
  });

  it("keychain mode exposes unavailable client storage without falling back to plaintext", async () => {
    const primary = createMockAuthStorage({
      loadClient: mock(() =>
        Promise.reject(new KeychainUnavailableError("keychain locked")),
      ),
    });
    const file = createMockAuthStorage({
      loadClient: mock(() => Promise.resolve(defaultClientRegistration)),
    });
    const legacy = createMockAuthStorage({
      loadClient: mock(() => Promise.resolve(defaultClientRegistration)),
    });
    const storage = new MigratingAuthStorage(
      primary,
      file,
      legacy,
      "keychain",
      "/home/test/.config/githits/config.toml",
    );

    await expect(storage.loadClient(BASE_URL)).rejects.toBeInstanceOf(
      AuthStoragePolicyError,
    );
    expect(file.loadClient).not.toHaveBeenCalled();
    expect(legacy.loadClient).not.toHaveBeenCalled();
  });

  it("migrates clients according to configured mode", async () => {
    const primary = createMockAuthStorage();
    const file = createMockAuthStorage();
    const legacy = createMockAuthStorage({
      loadClient: mock(() => Promise.resolve(defaultClientRegistration)),
    });
    const storage = new MigratingAuthStorage(primary, file, legacy, "file");

    await expect(storage.loadClient(BASE_URL)).resolves.toEqual(
      defaultClientRegistration,
    );
    expect(file.saveClient).toHaveBeenCalledWith(
      BASE_URL,
      defaultClientRegistration,
    );
    expect(legacy.clearClient).toHaveBeenCalledWith(BASE_URL);
  });

  it("file mode chooses newer legacy client when both plaintext stores exist", async () => {
    const older = {
      ...defaultClientRegistration,
      registeredAt: "2025-01-01T00:00:00Z",
    };
    const newer = {
      ...defaultClientRegistration,
      clientId: "newer-client",
      registeredAt: "2025-02-01T00:00:00Z",
    };
    const file = createMockAuthStorage({
      loadClient: mock(() => Promise.resolve(older)),
    });
    const legacy = createMockAuthStorage({
      loadClient: mock(() => Promise.resolve(newer)),
    });
    const storage = new MigratingAuthStorage(
      createMockAuthStorage(),
      file,
      legacy,
      "file",
    );

    await expect(storage.loadClient(BASE_URL)).resolves.toEqual(newer);
    expect(file.saveClient).toHaveBeenCalledWith(BASE_URL, newer);
    expect(legacy.clearClient).toHaveBeenCalledWith(BASE_URL);
  });

  it("re-persists tied canonical clients before clearing all legacy copies", async () => {
    const events: string[] = [];
    const canonical = {
      ...defaultClientRegistration,
      clientId: "canonical-client",
      registeredAt: "2025-01-01T00:00:00Z",
    };
    const file = createMockAuthStorage({
      loadClient: mock(() => Promise.resolve(canonical)),
      saveClient: mock(() => {
        events.push("canonical-save");
        return Promise.resolve();
      }),
    });
    const additionalLegacy = createMockAuthStorage({
      loadClient: mock(() =>
        Promise.resolve({
          ...defaultClientRegistration,
          clientId: "additional-legacy-client",
          registeredAt: canonical.registeredAt,
        }),
      ),
      clearClient: mock(() => {
        events.push("additional-legacy-clear");
        return Promise.reject(new Error("cleanup failed"));
      }),
    });
    const legacy = createMockAuthStorage({
      loadClient: mock(() =>
        Promise.resolve({
          ...defaultClientRegistration,
          clientId: "legacy-client",
          registeredAt: canonical.registeredAt,
        }),
      ),
      clearClient: mock(() => {
        events.push("legacy-clear");
        return Promise.resolve();
      }),
    });
    const storage = new MigratingAuthStorage(
      createMockAuthStorage(),
      file,
      legacy,
      "file",
      "test-config.toml",
      () => {},
      undefined,
      [additionalLegacy],
    );

    await expect(storage.loadClient(BASE_URL)).resolves.toEqual(canonical);
    expect(events).toEqual([
      "canonical-save",
      "additional-legacy-clear",
      "legacy-clear",
    ]);
    expect(file.saveClient).toHaveBeenCalledWith(BASE_URL, canonical);
  });

  it("reconciles invalid client timestamps through the canonical file", async () => {
    const canonical = {
      ...defaultClientRegistration,
      clientId: "canonical-client",
      registeredAt: "not-a-date",
    };
    const file = createMockAuthStorage({
      loadClient: mock(() => Promise.resolve(canonical)),
    });
    const legacy = createMockAuthStorage({
      loadClient: mock(() =>
        Promise.resolve({
          ...defaultClientRegistration,
          clientId: "legacy-client",
          registeredAt: "also-not-a-date",
        }),
      ),
    });
    const storage = new MigratingAuthStorage(
      createMockAuthStorage(),
      file,
      legacy,
      "file",
    );

    await expect(storage.loadClient(BASE_URL)).resolves.toEqual(canonical);
    expect(file.saveClient).toHaveBeenCalledWith(BASE_URL, canonical);
    expect(legacy.clearClient).toHaveBeenCalledWith(BASE_URL);
  });

  it("leaves legacy clients untouched when canonical reconciliation fails", async () => {
    const canonical = {
      ...defaultClientRegistration,
      clientId: "canonical-client",
      registeredAt: "2025-01-01T00:00:00Z",
    };
    const file = createMockAuthStorage({
      loadClient: mock(() => Promise.resolve(canonical)),
      saveClient: mock(() => Promise.reject(new Error("save failed"))),
    });
    const legacy = createMockAuthStorage({
      loadClient: mock(() =>
        Promise.resolve({
          ...defaultClientRegistration,
          clientId: "legacy-client",
          registeredAt: canonical.registeredAt,
        }),
      ),
    });
    const storage = new MigratingAuthStorage(
      createMockAuthStorage(),
      file,
      legacy,
      "file",
    );

    await expect(storage.loadClient(BASE_URL)).rejects.toThrow("save failed");
    expect(legacy.clearClient).not.toHaveBeenCalled();
  });

  it("clears keychain, file, and legacy stores best-effort", async () => {
    const primary = createMockAuthStorage({
      clearTokens: mock(() =>
        Promise.reject(new KeychainUnavailableError("keychain locked")),
      ),
    });
    const file = createMockAuthStorage();
    const legacy = createMockAuthStorage();
    const storage = new MigratingAuthStorage(primary, file, legacy, "keychain");

    await storage.clearTokens(BASE_URL);
    expect(file.clearTokens).toHaveBeenCalledWith(BASE_URL);
    expect(legacy.clearTokens).toHaveBeenCalledWith(BASE_URL);
  });

  it("reports active storage location", () => {
    const primary = createMockAuthStorage({
      getStorageLocation: mock(() => "System keychain (githits)"),
    });
    const file = createMockAuthStorage({
      getStorageLocation: mock(() => "/home/test/.config/githits/auth"),
    });

    expect(
      new MigratingAuthStorage(
        primary,
        file,
        createMockAuthStorage(),
        "keychain",
      ).getStorageLocation(),
    ).toBe("System keychain (githits)");
    expect(
      new MigratingAuthStorage(
        primary,
        file,
        createMockAuthStorage(),
        "file",
      ).getStorageLocation(),
    ).toBe("/home/test/.config/githits/auth");
  });

  describe("active-scoped clears", () => {
    const makeMetadata = () => ({
      load: mock(() => Promise.resolve(null)),
      saveFromTokens: mock(() => Promise.resolve()),
      clear: mock(() => Promise.resolve()),
    });

    it("reports a failed removal of file-mode login probe metadata", async () => {
      const probe = `${BASE_URL}/__githits_storage_probe__`;
      const metadata = makeMetadata();
      metadata.clear.mockRejectedValue(
        new Error("could not delete probe metadata"),
      );
      const store = new MigratingAuthStorage(
        createMockAuthStorage(),
        createMockAuthStorage(),
        createMockAuthStorage(),
        "file",
        "test-config.toml",
        () => {},
        metadata,
      );
      await store.saveAuthSession(
        probe,
        defaultClientRegistration,
        createValidTokenData(),
      );
      await expect(store.clearAuthSession(probe)).rejects.toThrow(
        "could not delete probe metadata",
      );
    });

    it("ignores probe metadata errors but prioritizes active keychain deadlines on logout", async () => {
      const probe = `${BASE_URL}/__githits_storage_probe__`;
      const metadata = makeMetadata();
      metadata.clear.mockRejectedValue(new Error("fixture metadata failure"));
      const primary = createMockAuthStorage();
      const store = new MigratingAuthStorage(
        primary,
        createMockAuthStorage(),
        createMockAuthStorage(),
        "keychain",
        undefined,
        undefined,
        metadata,
      );
      await expect(store.clearAuthSession(probe)).resolves.toBeUndefined();
      const timeout = new KeychainReadTimeoutError();
      primary.clearAuthSession = mock(async () => {
        throw timeout;
      });
      await expect(
        store.clearAuthSession(BASE_URL, { confirmPlaintextRemoval: true }),
      ).rejects.toBe(timeout);
      expect(metadata.clear).toHaveBeenCalledTimes(2);
    });

    it("reports a file-mode logout that cannot remove trusted session metadata", async () => {
      const file = createMockAuthStorage();
      const primary = createMockAuthStorage({
        clearAuthSession: mock(async () => {
          throw new KeychainReadTimeoutError();
        }),
      });
      const metadata = makeMetadata();
      metadata.clear.mockRejectedValue(
        new Error("session metadata is read-only"),
      );
      const store = new MigratingAuthStorage(
        primary,
        file,
        createMockAuthStorage(),
        "file",
        "test-config.toml",
        () => {},
        metadata,
      );

      await expect(
        store.clearAuthSession(BASE_URL, { confirmPlaintextRemoval: true }),
      ).rejects.toThrow("session metadata is read-only");
      expect(file.clearAuthSession).toHaveBeenCalledWith(BASE_URL, {
        confirmPlaintextRemoval: true,
      });
    });

    it("file mode clears file (and legacy) tokens but preserves keychain", async () => {
      const token = createValidTokenData();
      const primary = createMockAuthStorage({
        // Stale keychain copy that must NOT be wiped.
        loadTokens: mock(() => Promise.resolve(token)),
      });
      const file = createMockAuthStorage({
        loadTokens: mock(() => Promise.resolve(token)),
      });
      const legacy = createMockAuthStorage();
      const metadata = makeMetadata();
      const storage = new MigratingAuthStorage(
        primary,
        file,
        legacy,
        "file",
        "test-config.toml",
        () => {},
        metadata,
      );

      await expect(
        storage.clearActiveTokensIfUnchanged(BASE_URL, token),
      ).resolves.toBe(true);

      expect(file.clearTokens).toHaveBeenCalledWith(BASE_URL);
      expect(legacy.clearTokens).toHaveBeenCalledWith(BASE_URL);
      expect(primary.clearTokens).not.toHaveBeenCalled();
      expect(metadata.clear).toHaveBeenCalledWith(BASE_URL);
    });

    it("continues clearing active token stores after the first clear fails", async () => {
      const token = createValidTokenData();
      const primary = createMockAuthStorage();
      const file = createMockAuthStorage({
        loadTokens: mock(() => Promise.resolve(token)),
        clearTokens: mock(() => Promise.reject(new Error("file clear failed"))),
      });
      const legacy = createMockAuthStorage();
      const metadata = makeMetadata();
      const storage = new MigratingAuthStorage(
        primary,
        file,
        legacy,
        "file",
        "test-config.toml",
        () => {},
        metadata,
      );

      await expect(
        storage.clearActiveTokensIfUnchanged(BASE_URL, token),
      ).rejects.toThrow(/file clear failed/);

      expect(file.clearTokens).toHaveBeenCalledWith(BASE_URL);
      expect(legacy.clearTokens).toHaveBeenCalledWith(BASE_URL);
      expect(primary.clearTokens).not.toHaveBeenCalled();
      expect(metadata.clear).toHaveBeenCalledWith(BASE_URL);
    });

    it("file mode also clears a legacy-only token so it cannot resurrect", async () => {
      const token = createValidTokenData();
      const primary = createMockAuthStorage();
      const file = createMockAuthStorage(); // file empty
      const legacy = createMockAuthStorage({
        loadTokens: mock(() => Promise.resolve(token)),
      });
      const storage = new MigratingAuthStorage(primary, file, legacy, "file");

      await expect(
        storage.clearActiveTokensIfUnchanged(BASE_URL, token),
      ).resolves.toBe(true);

      expect(legacy.clearTokens).toHaveBeenCalledWith(BASE_URL);
      expect(file.clearTokens).toHaveBeenCalledWith(BASE_URL);
      expect(primary.clearTokens).not.toHaveBeenCalled();
    });

    it("keychain mode clears keychain tokens but preserves file", async () => {
      const token = createValidTokenData();
      const primary = createMockAuthStorage({
        loadTokens: mock(() => Promise.resolve(token)),
      });
      const file = createMockAuthStorage({
        // Good file token that must survive a keychain-mode refresh failure.
        loadTokens: mock(() => Promise.resolve(token)),
      });
      const legacy = createMockAuthStorage();
      const metadata = makeMetadata();
      const storage = new MigratingAuthStorage(
        primary,
        file,
        legacy,
        "keychain",
        "test-config.toml",
        () => {},
        metadata,
      );

      await expect(
        storage.clearActiveTokensIfUnchanged(BASE_URL, token),
      ).resolves.toBe(true);

      expect(primary.clearTokens).toHaveBeenCalledWith(BASE_URL);
      expect(file.clearTokens).not.toHaveBeenCalled();
      expect(legacy.clearTokens).not.toHaveBeenCalled();
      expect(metadata.clear).toHaveBeenCalledWith(BASE_URL);
    });

    it("does not clear when a newer active token replaced the expected one", async () => {
      const expected = createValidTokenData({ accessToken: "old" });
      const newer = createValidTokenData({ accessToken: "new" });
      const primary = createMockAuthStorage();
      const file = createMockAuthStorage({
        loadTokens: mock(() => Promise.resolve(newer)),
      });
      const legacy = createMockAuthStorage();
      const metadata = makeMetadata();
      const storage = new MigratingAuthStorage(
        primary,
        file,
        legacy,
        "file",
        "test-config.toml",
        () => {},
        metadata,
      );

      await expect(
        storage.clearActiveTokensIfUnchanged(BASE_URL, expected),
      ).resolves.toBe(false);

      expect(file.clearTokens).not.toHaveBeenCalled();
      expect(legacy.clearTokens).not.toHaveBeenCalled();
      expect(metadata.clear).not.toHaveBeenCalled();
    });

    it("exposes unavailable keychain storage before clearing tokens", async () => {
      const token = createValidTokenData();
      const primary = createMockAuthStorage({
        loadTokens: mock(() =>
          Promise.reject(new KeychainUnavailableError("locked")),
        ),
      });
      const storage = new MigratingAuthStorage(
        primary,
        createMockAuthStorage(),
        createMockAuthStorage(),
        "keychain",
      );

      await expect(
        storage.clearActiveTokensIfUnchanged(BASE_URL, token),
      ).rejects.toBeInstanceOf(AuthStoragePolicyError);
      expect(primary.clearTokens).not.toHaveBeenCalled();
    });

    it("clearActiveClient (file mode) clears file + legacy client, not keychain", async () => {
      const primary = createMockAuthStorage();
      const file = createMockAuthStorage();
      const legacy = createMockAuthStorage();
      const storage = new MigratingAuthStorage(primary, file, legacy, "file");

      await storage.clearActiveClient(BASE_URL);

      expect(file.clearClient).toHaveBeenCalledWith(BASE_URL);
      expect(legacy.clearClient).toHaveBeenCalledWith(BASE_URL);
      expect(primary.clearClient).not.toHaveBeenCalled();
    });

    it("continues clearing active client stores after the first clear fails", async () => {
      const primary = createMockAuthStorage();
      const file = createMockAuthStorage({
        clearClient: mock(() =>
          Promise.reject(new Error("file client clear failed")),
        ),
      });
      const legacy = createMockAuthStorage();
      const storage = new MigratingAuthStorage(primary, file, legacy, "file");

      await expect(storage.clearActiveClient(BASE_URL)).rejects.toThrow(
        /file client clear failed/,
      );

      expect(file.clearClient).toHaveBeenCalledWith(BASE_URL);
      expect(legacy.clearClient).toHaveBeenCalledWith(BASE_URL);
      expect(primary.clearClient).not.toHaveBeenCalled();
    });

    it("clearActiveClient (keychain mode) clears keychain client only", async () => {
      const primary = createMockAuthStorage();
      const file = createMockAuthStorage();
      const legacy = createMockAuthStorage();
      const storage = new MigratingAuthStorage(
        primary,
        file,
        legacy,
        "keychain",
      );

      await storage.clearActiveClient(BASE_URL);

      expect(primary.clearClient).toHaveBeenCalledWith(BASE_URL);
      expect(file.clearClient).not.toHaveBeenCalled();
      expect(legacy.clearClient).not.toHaveBeenCalled();
    });

    it("logout-style clears still wipe every backend (regression guard)", async () => {
      const primary = createMockAuthStorage();
      const file = createMockAuthStorage();
      const legacy = createMockAuthStorage();
      const metadata = makeMetadata();
      const storage = new MigratingAuthStorage(
        primary,
        file,
        legacy,
        "keychain",
        "test-config.toml",
        () => {},
        metadata,
      );

      await storage.clearAuthSession(BASE_URL);
      expect(primary.clearAuthSession).toHaveBeenCalledWith(BASE_URL);
      expect(file.clearAuthSession).toHaveBeenCalledWith(BASE_URL);
      expect(legacy.clearAuthSession).toHaveBeenCalledWith(BASE_URL);

      await storage.clearClient(BASE_URL);
      expect(primary.clearClient).toHaveBeenCalledWith(BASE_URL);
      expect(file.clearClient).toHaveBeenCalledWith(BASE_URL);
      expect(legacy.clearClient).toHaveBeenCalledWith(BASE_URL);
    });
  });
});

import { describe, expect, it, mock, spyOn } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  KeychainReadTimeoutError,
  KeychainUnavailableError,
} from "../services/keyring-service.js";
import { MigratingAuthStorage } from "../services/migrating-auth-storage.js";
import { createMockAuthStorage } from "../services/test-helpers.js";
import { logoutRetry } from "../shared/auth-namespace.js";
import { logoutAction, noSessionBus } from "./logout.js";

describe("logoutAction", () => {
  const mcpUrl = "https://mcp.githits.com";

  it("checks only local bus hints for desktop logout advice", () => {
    expect(noSessionBus({})).toBe(true);
    expect(noSessionBus({ DBUS_SESSION_BUS_ADDRESS: "" })).toBe(true);
    expect(
      noSessionBus({ DBUS_SESSION_BUS_ADDRESS: "unix:path=/missing" }),
    ).toBe(false);
    const dir = mkdtempSync(join(tmpdir(), "logout-runtime-"));
    try {
      expect(noSessionBus({ XDG_RUNTIME_DIR: dir })).toBe(true);
      writeFileSync(join(dir, "bus"), "");
      expect(noSessionBus({ XDG_RUNTIME_DIR: dir })).toBe(false);
    } finally {
      rmSync(dir, { recursive: true });
    }
  });

  it("never offers a retry against a different server or storage mode", () => {
    for (const env of [
      { GITHITS_ENV: "dev" },
      { GITHITS_MCP_URL: "https://custom.example.test" },
    ]) {
      for (const needsKeychain of [false, true]) {
        const advice = logoutRetry(needsKeychain, env);
        expect(advice).toContain("run the same command again");
        expect(advice).not.toContain("npx");
      }
    }
    expect(logoutRetry(false, {})).toEndWith("  npx -y githits@latest logout");
    expect(logoutRetry(false, { GITHITS_AUTH_STORAGE: "file" })).not.toContain(
      "npx",
    );
    expect(
      logoutRetry(true, { GITHITS_AUTH_STORAGE: "file" }, "linux"),
    ).toEndWith("  GITHITS_AUTH_STORAGE=keychain npx -y githits@latest logout");
    expect(logoutRetry(true, {}, "win32")).toContain(
      "with GITHITS_AUTH_STORAGE set to keychain",
    );
  });

  it("clears tokens and client registration when logged in", async () => {
    const consoleSpy = spyOn(console, "log").mockImplementation(() => {});
    const authStorage = createMockAuthStorage();

    await logoutAction({ storageMode: "keychain", authStorage, mcpUrl });

    expect(authStorage.loadTokens).not.toHaveBeenCalled();
    expect(authStorage.clearAuthSession).toHaveBeenCalledWith(mcpUrl, {
      confirmPlaintextRemoval: true,
    });
    consoleSpy.mockRestore();
  });

  it("records a logout diagnostics breadcrumb", async () => {
    const consoleSpy = spyOn(console, "log").mockImplementation(() => {});
    const authStorage = createMockAuthStorage();
    const authDiagnostics = {
      recordClear: mock(() => Promise.resolve()),
      load: mock(() => Promise.resolve(null)),
    };

    await logoutAction({
      storageMode: "keychain",
      authStorage,
      mcpUrl,
      authDiagnostics,
    });

    expect(authDiagnostics.recordClear).toHaveBeenCalledWith(mcpUrl, "logout");
    consoleSpy.mockRestore();
  });

  it("clears both tokens and client without checking login state", async () => {
    const consoleSpy = spyOn(console, "log").mockImplementation(() => {});
    const authStorage = createMockAuthStorage();

    await logoutAction({ storageMode: "keychain", authStorage, mcpUrl });

    // Idempotent cleanup removes orphaned client registrations.
    expect(authStorage.clearAuthSession).toHaveBeenCalledWith(mcpUrl, {
      confirmPlaintextRemoval: true,
    });
    expect(authStorage.loadTokens).not.toHaveBeenCalled();
    const output = consoleSpy.mock.calls.map((c) => c[0]).join("\n");
    expect(output).toContain("Logged out");
    expect(output).not.toContain("Environment:");
    consoleSpy.mockRestore();
  });

  it.each(["keychain", "file", "legacy", "metadata"])(
    "does not report logout after a %s failure in keychain mode",
    async (failed) => {
      const printed = spyOn(console, "log").mockImplementation(() => {});
      const clear = (name: string) =>
        mock(async () => {
          if (name !== failed) return;
          if (name === "keychain")
            throw new KeychainUnavailableError("private-sentinel");
          throw new Error("Cannot clear credential file");
        });
      const stores = ["keychain", "file", "legacy"].map((name) =>
        createMockAuthStorage({ clearAuthSession: clear(name) }),
      );
      const metadata = {
        load: mock(async () => null),
        saveFromTokens: mock(async () => {}),
        clear: clear("metadata"),
      };
      const authStorage = new MigratingAuthStorage(
        stores[0]!,
        stores[1]!,
        stores[2]!,
        "keychain",
        undefined,
        undefined,
        metadata,
      );
      const authDiagnostics = {
        recordClear: mock(async () => {}),
        load: mock(async () => null),
      };
      try {
        await expect(
          logoutAction({
            storageMode: "keychain",
            authStorage,
            mcpUrl,
            authDiagnostics,
          }),
        ).rejects.toThrow(
          failed === "keychain"
            ? "You may still be signed in."
            : "Cannot clear credential file",
        );
        for (const store of stores)
          expect(store.clearAuthSession).toHaveBeenCalledTimes(1);
        expect(metadata.clear).toHaveBeenCalledTimes(1);
        expect(authDiagnostics.recordClear).not.toHaveBeenCalled();
        expect(printed).not.toHaveBeenCalled();
      } finally {
        printed.mockRestore();
      }
    },
  );

  it("reports file-mode logout after an inactive keychain timeout", async () => {
    const consoleSpy = spyOn(console, "log").mockImplementation(() => {});
    const primary = createMockAuthStorage({
      clearAuthSession: mock(async () => {
        throw new KeychainReadTimeoutError();
      }),
    });
    const file = createMockAuthStorage();
    const legacy = createMockAuthStorage();
    const authStorage = new MigratingAuthStorage(primary, file, legacy, "file");
    try {
      await logoutAction({ storageMode: "file", authStorage, mcpUrl });
      expect(file.clearAuthSession).toHaveBeenCalledWith(mcpUrl, {
        confirmPlaintextRemoval: true,
      });
      expect(legacy.clearAuthSession).toHaveBeenCalledWith(mcpUrl, {
        confirmPlaintextRemoval: true,
      });
      expect(consoleSpy).toHaveBeenCalledWith("Logged out.");
    } finally {
      consoleSpy.mockRestore();
    }
  });

  it("propagates session clear failures", async () => {
    const consoleSpy = spyOn(console, "log").mockImplementation(() => {});
    const authStorage = createMockAuthStorage({
      clearAuthSession: mock(() =>
        Promise.reject(new KeychainUnavailableError("keychain locked")),
      ),
    });

    await expect(
      logoutAction({ storageMode: "keychain", authStorage, mcpUrl }),
    ).rejects.toThrow(KeychainUnavailableError);
    expect(authStorage.loadTokens).not.toHaveBeenCalled();
    expect(authStorage.clearAuthSession).toHaveBeenCalledWith(mcpUrl, {
      confirmPlaintextRemoval: true,
    });
    consoleSpy.mockRestore();
  });
});

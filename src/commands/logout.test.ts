import { describe, expect, it, mock, spyOn } from "bun:test";
import {
  KeychainReadTimeoutError,
  KeychainUnavailableError,
} from "../services/keyring-service.js";
import { MigratingAuthStorage } from "../services/migrating-auth-storage.js";
import { createMockAuthStorage } from "../services/test-helpers.js";
import { logoutAction } from "./logout.js";

describe("logoutAction", () => {
  const mcpUrl = "https://mcp.githits.com";

  it("clears tokens and client registration when logged in", async () => {
    const consoleSpy = spyOn(console, "log").mockImplementation(() => {});
    const authStorage = createMockAuthStorage();

    await logoutAction({ authStorage, mcpUrl });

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

    await logoutAction({ authStorage, mcpUrl, authDiagnostics });

    expect(authDiagnostics.recordClear).toHaveBeenCalledWith(mcpUrl, "logout");
    consoleSpy.mockRestore();
  });

  it("clears both tokens and client without checking login state", async () => {
    const consoleSpy = spyOn(console, "log").mockImplementation(() => {});
    const authStorage = createMockAuthStorage();

    await logoutAction({ authStorage, mcpUrl });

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
      await logoutAction({ authStorage, mcpUrl });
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

    await expect(logoutAction({ authStorage, mcpUrl })).rejects.toThrow(
      KeychainUnavailableError,
    );
    expect(authStorage.loadTokens).not.toHaveBeenCalled();
    expect(authStorage.clearAuthSession).toHaveBeenCalledWith(mcpUrl, {
      confirmPlaintextRemoval: true,
    });
    consoleSpy.mockRestore();
  });
});

import { describe, expect, it, mock } from "bun:test";
import { KeychainAuthStorage } from "./keychain-auth-storage.js";
import { KeychainUnavailableError } from "./keyring-service.js";
import {
  createMockKeyringService,
  createValidTokenData,
  defaultClientRegistration,
} from "./test-helpers.js";

describe("KeychainAuthStorage", () => {
  const BASE_URL = "https://mcp.githits.com";

  describe("loadTokens", () => {
    it("returns null when keyring returns null", async () => {
      const keyring = createMockKeyringService();
      const storage = new KeychainAuthStorage(keyring);

      const result = await storage.loadTokens(BASE_URL);
      expect(result).toBeNull();
    });

    it("returns parsed TokenData for valid JSON", async () => {
      const tokenData = createValidTokenData();
      const keyring = createMockKeyringService({
        getPassword: mock(async () => JSON.stringify(tokenData)),
      });
      const storage = new KeychainAuthStorage(keyring);

      const result = await storage.loadTokens(BASE_URL);
      expect(result).toEqual(tokenData);
    });

    it("returns null for corrupt JSON in keyring", async () => {
      const keyring = createMockKeyringService({
        getPassword: mock(async () => "not valid json{{{"),
      });
      const storage = new KeychainAuthStorage(keyring);

      const result = await storage.loadTokens(BASE_URL);
      expect(result).toBeNull();
    });

    it("returns null for JSON missing required fields", async () => {
      const keyring = createMockKeyringService({
        getPassword: mock(async () => JSON.stringify({ accessToken: "abc" })),
      });
      const storage = new KeychainAuthStorage(keyring);

      const result = await storage.loadTokens(BASE_URL);
      expect(result).toBeNull();
    });

    it("returns null for empty-string fields", async () => {
      const keyring = createMockKeyringService({
        getPassword: mock(async () =>
          JSON.stringify({
            accessToken: "",
            refreshToken: "valid",
            createdAt: "2025-01-15T10:30:00Z",
            expiresAt: null,
          }),
        ),
      });
      const storage = new KeychainAuthStorage(keyring);

      const result = await storage.loadTokens(BASE_URL);
      expect(result).toBeNull();
    });

    it("returns null for non-object JSON values", async () => {
      const keyring = createMockKeyringService({
        getPassword: mock(async () => '"just a string"'),
      });
      const storage = new KeychainAuthStorage(keyring);

      const result = await storage.loadTokens(BASE_URL);
      expect(result).toBeNull();
    });

    it("normalizes trailing slashes on base URL", async () => {
      const tokenData = createValidTokenData();
      const getPassword = mock(async () => JSON.stringify(tokenData));
      const keyring = createMockKeyringService({ getPassword });
      const storage = new KeychainAuthStorage(keyring);

      await storage.loadTokens(`${BASE_URL}/`);

      expect(getPassword).toHaveBeenCalledWith(
        "githits",
        `v1:tokens:${BASE_URL}`,
      );
    });
  });

  describe("saveTokens", () => {
    it("serializes and stores with correct key", async () => {
      const setPassword = mock(
        async (_service: string, _account: string, _password: string) => {},
      );
      const keyring = createMockKeyringService({ setPassword });
      const storage = new KeychainAuthStorage(keyring);
      const tokenData = createValidTokenData();

      await storage.saveTokens(BASE_URL, tokenData);

      expect(setPassword).toHaveBeenCalledWith(
        "githits",
        `v1:tokens:${BASE_URL}`,
        JSON.stringify(tokenData),
        "rotation",
      );
    });
  });

  describe("clearTokens", () => {
    it("calls deletePassword with correct key", async () => {
      const deletePassword = mock(
        async (_service: string, _account: string) => true,
      );
      const keyring = createMockKeyringService({ deletePassword });
      const storage = new KeychainAuthStorage(keyring);

      await storage.clearTokens(BASE_URL);

      expect(deletePassword).toHaveBeenCalledWith(
        "githits",
        `v1:tokens:${BASE_URL}`,
      );
    });

    it("propagates KeychainUnavailableError from deletePassword", async () => {
      const keyring = createMockKeyringService({
        deletePassword: mock(async () => {
          throw new KeychainUnavailableError("access denied");
        }),
      });
      const storage = new KeychainAuthStorage(keyring);

      await expect(storage.clearTokens(BASE_URL)).rejects.toThrow(
        KeychainUnavailableError,
      );
    });

    it("clearActiveTokensIfUnchanged delegates to the single-backend CAS clear", async () => {
      const token = createValidTokenData();
      const deletePassword = mock(async () => true);
      const keyring = createMockKeyringService({
        getPassword: mock(async () => JSON.stringify(token)),
        deletePassword,
      });
      const storage = new KeychainAuthStorage(keyring);

      await expect(
        storage.clearActiveTokensIfUnchanged(BASE_URL, token),
      ).resolves.toBe(true);
      expect(deletePassword).toHaveBeenCalledWith(
        "githits",
        `v1:tokens:${BASE_URL}`,
      );
    });

    it("clearActiveClient delegates to clearClient", async () => {
      const deletePassword = mock(async () => true);
      const keyring = createMockKeyringService({ deletePassword });
      const storage = new KeychainAuthStorage(keyring);

      await storage.clearActiveClient(BASE_URL);
      expect(deletePassword).toHaveBeenCalledWith(
        "githits",
        `v1:client:${BASE_URL}`,
      );
    });
  });

  describe("clearAuthSession", () => {
    it("attempts client cleanup even when token cleanup fails", async () => {
      const deletePassword = mock(async (_service: string, account: string) => {
        if (account.startsWith("v1:tokens:")) {
          throw new KeychainUnavailableError("token delete failed");
        }
        return true;
      });
      const keyring = createMockKeyringService({ deletePassword });
      const storage = new KeychainAuthStorage(keyring);

      await expect(storage.clearAuthSession(BASE_URL)).rejects.toThrow(
        "token delete failed",
      );

      expect(deletePassword).toHaveBeenCalledWith(
        "githits",
        `v1:client:${BASE_URL}`,
      );
    });
  });

  describe("loadClient", () => {
    it("returns null when keyring returns null", async () => {
      const keyring = createMockKeyringService();
      const storage = new KeychainAuthStorage(keyring);

      const result = await storage.loadClient(BASE_URL);
      expect(result).toBeNull();
    });

    it("returns parsed ClientRegistration for valid JSON", async () => {
      const keyring = createMockKeyringService({
        getPassword: mock(async () =>
          JSON.stringify(defaultClientRegistration),
        ),
      });
      const storage = new KeychainAuthStorage(keyring);

      const result = await storage.loadClient(BASE_URL);
      expect(result).toEqual(defaultClientRegistration);
    });

    it("returns null for JSON missing required fields", async () => {
      const keyring = createMockKeyringService({
        getPassword: mock(async () =>
          JSON.stringify({ clientId: "only-this" }),
        ),
      });
      const storage = new KeychainAuthStorage(keyring);

      const result = await storage.loadClient(BASE_URL);
      expect(result).toBeNull();
    });

    it("returns null for empty-string fields", async () => {
      const keyring = createMockKeyringService({
        getPassword: mock(async () =>
          JSON.stringify({
            clientId: "",
            clientSecret: "valid",
            redirectUri: "http://127.0.0.1:8080/callback",
            registeredAt: "2025-01-15T10:30:00Z",
          }),
        ),
      });
      const storage = new KeychainAuthStorage(keyring);

      const result = await storage.loadClient(BASE_URL);
      expect(result).toBeNull();
    });

    it("uses correct key prefix for clients", async () => {
      const getPassword = mock(async () => null);
      const keyring = createMockKeyringService({ getPassword });
      const storage = new KeychainAuthStorage(keyring);

      await storage.loadClient(BASE_URL);

      expect(getPassword).toHaveBeenCalledWith(
        "githits",
        `v1:client:${BASE_URL}`,
      );
    });
  });

  describe("saveClient", () => {
    it("serializes and stores with correct key", async () => {
      const setPassword = mock(
        async (_service: string, _account: string, _password: string) => {},
      );
      const keyring = createMockKeyringService({ setPassword });
      const storage = new KeychainAuthStorage(keyring);

      await storage.saveClient(BASE_URL, defaultClientRegistration);

      expect(setPassword).toHaveBeenCalledWith(
        "githits",
        `v1:client:${BASE_URL}`,
        JSON.stringify(defaultClientRegistration),
      );
    });
  });

  describe("clearClient", () => {
    it("calls deletePassword with correct key", async () => {
      const deletePassword = mock(
        async (_service: string, _account: string) => true,
      );
      const keyring = createMockKeyringService({ deletePassword });
      const storage = new KeychainAuthStorage(keyring);

      await storage.clearClient(BASE_URL);

      expect(deletePassword).toHaveBeenCalledWith(
        "githits",
        `v1:client:${BASE_URL}`,
      );
    });

    it("propagates KeychainUnavailableError from deletePassword", async () => {
      const keyring = createMockKeyringService({
        deletePassword: mock(async () => {
          throw new KeychainUnavailableError("access denied");
        }),
      });
      const storage = new KeychainAuthStorage(keyring);

      await expect(storage.clearClient(BASE_URL)).rejects.toThrow(
        KeychainUnavailableError,
      );
    });
  });

  describe("getStorageLocation", () => {
    it("returns platform-specific descriptive string", () => {
      const keyring = createMockKeyringService();
      const storage = new KeychainAuthStorage(keyring);
      const location = storage.getStorageLocation();

      expect(location).toContain("githits");
      if (process.platform === "darwin") {
        expect(location).toBe("macOS Keychain (githits)");
      } else if (process.platform === "win32") {
        expect(location).toBe("Windows Credential Manager (githits)");
      } else {
        expect(location).toBe("System keychain (githits)");
      }
    });
  });
});

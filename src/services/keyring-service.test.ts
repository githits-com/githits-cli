import { describe, expect, it, mock } from "bun:test";
import {
  KeychainReadTimeoutError,
  KeychainUnavailableError,
} from "./keyring-service.js";

/**
 * Mock Entry class that replaces @napi-rs/keyring Entry in tests.
 * Each test creates a fresh mock with configurable behavior.
 */
let mockGetPassword: (
  signal?: AbortSignal,
) => string | null | Promise<string | null> = () => null;
let mockSetPassword: (password: string) => void = () => {};
let mockDeleteCredential: () => boolean = () => false;

mock.module("@napi-rs/keyring", () => ({
  AsyncEntry: class MockAsyncEntry {
    async getPassword(signal?: AbortSignal): Promise<string | null> {
      return mockGetPassword(signal);
    }
  },
  Entry: class MockEntry {
    constructor(
      public service: string,
      public username: string,
    ) {}
    setPassword(password: string) {
      mockSetPassword(password);
    }
    deleteCredential() {
      return mockDeleteCredential();
    }
  },
}));

// Import after mock.module so the mock is active
const { KeyringServiceImpl } = await import("./keyring-service.js");

describe("KeyringServiceImpl", () => {
  describe("getPassword", () => {
    it("returns null when entry is not found", async () => {
      mockGetPassword = () => null;
      const service = new KeyringServiceImpl();

      expect(await service.getPassword("githits", "v1:tokens:url")).toBeNull();
    });

    it("returns stored password string", async () => {
      mockGetPassword = () => '{"accessToken":"abc"}';
      const service = new KeyringServiceImpl();

      expect(await service.getPassword("githits", "v1:tokens:url")).toBe(
        '{"accessToken":"abc"}',
      );
    });

    it("throws KeychainUnavailableError on platform error", async () => {
      mockGetPassword = () => {
        throw new Error("Platform secure storage failure");
      };
      const service = new KeyringServiceImpl();

      await expect(
        service.getPassword("githits", "v1:tokens:url"),
      ).rejects.toThrow(KeychainUnavailableError);
    });

    it("includes original error message in KeychainUnavailableError", async () => {
      mockGetPassword = () => {
        throw new Error("NoStorageAccess");
      };
      const service = new KeyringServiceImpl();

      try {
        await service.getPassword("githits", "v1:tokens:url");
        expect.unreachable("should have thrown");
      } catch (error) {
        expect(error).toBeInstanceOf(KeychainUnavailableError);
        expect((error as KeychainUnavailableError).message).toContain(
          "NoStorageAccess",
        );
      }
    });
  });

  it("reports a stalled read and exits it with a typed timeout", async () => {
    let signal: AbortSignal | undefined;
    mockGetPassword = (readSignal) => {
      signal = readSignal;
      return new Promise(() => {});
    };
    const onWait = mock(() => {});
    const service = new KeyringServiceImpl(1, 15, onWait);
    await expect(service.getPassword("githits", "fixture")).rejects.toThrow(
      KeychainReadTimeoutError,
    );
    expect(onWait).toHaveBeenCalledTimes(1);
    expect(signal?.aborted).toBe(true);
  });

  describe("setPassword", () => {
    it("stores value without error", async () => {
      const setFn = mock((_password: string) => {});
      mockSetPassword = setFn;
      const service = new KeyringServiceImpl();

      await service.setPassword("githits", "v1:tokens:url", "secret");
      expect(setFn).toHaveBeenCalledWith("secret");
    });

    it("throws KeychainUnavailableError on platform error", async () => {
      mockSetPassword = () => {
        throw new Error("NoStorageAccess");
      };
      const service = new KeyringServiceImpl();

      await expect(
        service.setPassword("githits", "v1:tokens:url", "secret"),
      ).rejects.toThrow(KeychainUnavailableError);
    });
  });

  describe("deletePassword", () => {
    it("returns false when entry is not found", async () => {
      mockDeleteCredential = () => false;
      const service = new KeyringServiceImpl();

      expect(await service.deletePassword("githits", "v1:tokens:url")).toBe(
        false,
      );
    });

    it("returns true when entry is deleted", async () => {
      mockDeleteCredential = () => true;
      const service = new KeyringServiceImpl();

      expect(await service.deletePassword("githits", "v1:tokens:url")).toBe(
        true,
      );
    });

    it("throws KeychainUnavailableError on platform error", async () => {
      mockDeleteCredential = () => {
        throw new Error("Access denied");
      };
      const service = new KeyringServiceImpl();

      await expect(
        service.deletePassword("githits", "v1:tokens:url"),
      ).rejects.toThrow(KeychainUnavailableError);
    });
  });

  describe("KeychainUnavailableError", () => {
    it("preserves original error as cause", () => {
      const original = new Error("No storage daemon");
      const error = new KeychainUnavailableError("unavailable", original);

      expect(error.name).toBe("KeychainUnavailableError");
      expect(error.message).toBe("unavailable");
      expect(error.cause).toBe(original);
    });
  });
});

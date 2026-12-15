import { describe, expect, it, mock } from "bun:test";
import {
  KeychainReadTimeoutError,
  KeychainUnavailableError,
  keychainReadDeadline,
} from "./keyring-service.js";

/**
 * Mock AsyncEntry class that replaces @napi-rs/keyring AsyncEntry in tests.
 * Each test creates a fresh mock with configurable behavior.
 */
let mockGetPassword: (
  service: string,
  account: string,
) => string | null | Promise<string | null> = () => null;
let mockSetPassword: (password: string) => void | Promise<void> = () => {};
let mockDeleteCredential: () => boolean | Promise<boolean> = () => false;

const kernelDeletes = mock(
  (_service: string, _account: string, _store: string): void => {},
);
mock.module("@napi-rs/keyring", () => ({
  Entry: class {
    constructor(
      readonly service: string,
      readonly account: string,
      readonly options: { linux: { store: string } },
    ) {}
    deleteCredential(): void {
      kernelDeletes(this.service, this.account, this.options.linux.store);
    }
  },
  AsyncEntry: class MockAsyncEntry {
    constructor(
      readonly service: string,
      readonly account: string,
    ) {}
    async getPassword(): Promise<string | null> {
      return mockGetPassword(this.service, this.account);
    }
    async setPassword(password: string): Promise<void> {
      await mockSetPassword(password);
    }
    async deleteCredential(): Promise<boolean> {
      return mockDeleteCredential();
    }
  },
}));

// Import after mock.module so the mock is active
const { KeyringServiceImpl, keychainWaitNotice } = await import(
  "./keyring-service.js"
);

it.skipIf(process.platform !== "linux")(
  "clears both inactive Linux accounts through keyutils without a bus",
  async () => {
    const { clearLinuxKeychainWithoutPrompt } = await import(
      "./linux-secret-service.js"
    );
    const original = process.env.DBUS_SESSION_BUS_ADDRESS;
    process.env.DBUS_SESSION_BUS_ADDRESS = "unix:path=/dev/null/missing";
    try {
      await clearLinuxKeychainWithoutPrompt("githits", ["tokens", "client"]);
      expect(kernelDeletes.mock.calls).toEqual([
        ["githits", "tokens", "keyutils"],
        ["githits", "client", "keyutils"],
      ]);
    } finally {
      if (original === undefined) delete process.env.DBUS_SESSION_BUS_ADDRESS;
      else process.env.DBUS_SESSION_BUS_ADDRESS = original;
    }
  },
);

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

  it.each([
    [true, false, 60_000],
    [false, false, 10_000],
    [true, true, 10_000],
    [false, true, 10_000],
  ])("sets the deadline for terminal=%s and MCP=%s", (tty, mcp, ms) => {
    expect(keychainReadDeadline(tty, mcp)).toBe(ms);
  });

  it("returns fast reads without a notice", async () => {
    mockGetPassword = () => "fixture";
    const onWait = mock(() => {});
    const service = new KeyringServiceImpl(5, 100, onWait);
    expect(await service.getPassword("githits", "fast")).toBe("fixture");
    expect(onWait).not.toHaveBeenCalled();
  });

  it("reports a slow write or delete once and stays silent for fast ones", async () => {
    const write = Promise.withResolvers<void>();
    const remove = Promise.withResolvers<boolean>();
    mockSetPassword = () => write.promise;
    mockDeleteCredential = () => remove.promise;
    let noticed = Promise.withResolvers<string>();
    const onWait = mock((message: string) => noticed.resolve(message));
    const service = new KeyringServiceImpl(5, undefined, onWait);

    const writing = service.setPassword("githits", "fixture", "value");
    expect(await noticed.promise).toMatch(/Waiting for .+ access/);
    write.resolve();
    await writing;

    noticed = Promise.withResolvers<string>();
    const removing = service.deletePassword("githits", "fixture");
    expect(await noticed.promise).toMatch(/Waiting for .+ access/);
    remove.resolve(true);
    expect(await removing).toBe(true);
    expect(onWait).toHaveBeenCalledTimes(2);

    mockSetPassword = () => {};
    mockDeleteCredential = () => false;
    await service.setPassword("githits", "fixture", "value");
    await service.deletePassword("githits", "fixture");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(onWait).toHaveBeenCalledTimes(2);
  });

  it("sends a slow write notice to the MCP request that waits on it", async () => {
    const write = Promise.withResolvers<void>();
    mockSetPassword = () => write.promise;
    const noticed = Promise.withResolvers<string>();
    const onWait = mock(() => {});
    const service = new KeyringServiceImpl(5, undefined, onWait);
    const writing = keychainWaitNotice.run(noticed.resolve, () =>
      service.setPassword("githits", "fixture", "value"),
    );
    expect(await noticed.promise).toMatch(/Waiting for .+ access/);
    write.resolve();
    await writing;
    expect(onWait).not.toHaveBeenCalled();
    mockSetPassword = () => {};
  });

  it("reports one slow wait and shares the same read across callers", async () => {
    const native = Promise.withResolvers<string>();
    const noticed = Promise.withResolvers<string>();
    const read = mock(() => native.promise);
    mockGetPassword = read;
    const onWait = mock(noticed.resolve);
    const service = new KeyringServiceImpl(5, 1000, onWait);
    const first = service.getPassword("githits", "fixture");
    const joined = service.getPassword("githits", "fixture");
    expect(await noticed.promise).toMatch(
      /Waiting for .+ access. Approve the prompt/,
    );
    expect(read).toHaveBeenCalledTimes(1);
    native.resolve("fixture-result");
    expect(await Promise.all([first, joined])).toEqual([
      "fixture-result",
      "fixture-result",
    ]);
    expect(onWait).toHaveBeenCalledTimes(1);
  });

  it("waits for a different key without sharing its result", async () => {
    const native = Promise.withResolvers<string>();
    const read = mock((_service: string, account: string) =>
      account === "first" ? native.promise : "second-result",
    );
    mockGetPassword = read;
    const service = new KeyringServiceImpl();
    const first = service.getPassword("githits", "first");
    const second = service.getPassword("githits", "second");
    await Promise.resolve();
    expect(read.mock.calls).toEqual([["githits", "first"]]);
    native.resolve("first-result");
    expect(await Promise.all([first, second])).toEqual([
      "first-result",
      "second-result",
    ]);
    expect(read.mock.calls).toEqual([
      ["githits", "first"],
      ["githits", "second"],
    ]);
  });

  it("continues with a different key after the first key fails", async () => {
    const native = Promise.withResolvers<string>();
    const read = mock((_service: string, account: string) =>
      account === "first" ? native.promise : "second-result",
    );
    mockGetPassword = read;
    const service = new KeyringServiceImpl();
    const first = service
      .getPassword("githits", "first")
      .catch((error: unknown) => error);
    const second = service.getPassword("githits", "second");
    await Promise.resolve();
    expect(read.mock.calls).toEqual([["githits", "first"]]);
    native.reject(new Error("Fixture key unavailable"));
    expect(await first).toBeInstanceOf(KeychainUnavailableError);
    expect(await second).toBe("second-result");
    expect(read.mock.calls).toEqual([
      ["githits", "first"],
      ["githits", "second"],
    ]);
  });

  it("retains a stalled read after a typed caller timeout", async () => {
    const native = Promise.withResolvers<string>();
    const read = mock(() => native.promise);
    mockGetPassword = read;
    const onWait = mock(() => {});
    const service = new KeyringServiceImpl(1, 25, onWait);
    try {
      for (const key of ["fixture", "fixture", "another-key"]) {
        await expect(service.getPassword("githits", key)).rejects.toThrow(
          KeychainReadTimeoutError,
        );
      }
      expect(onWait).toHaveBeenCalledTimes(1);
      expect(read).toHaveBeenCalledTimes(1);
    } finally {
      native.resolve("late");
      await native.promise;
      // AsyncEntry.getPassword and the raw caller each settle before releasing the slot.
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    mockGetPassword = () => "recovered";
    expect(await service.getPassword("githits", "another-key")).toBe(
      "recovered",
    );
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

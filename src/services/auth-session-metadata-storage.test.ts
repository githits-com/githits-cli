import { describe, expect, it, mock } from "bun:test";
import { AuthSessionMetadataStorage } from "./auth-session-metadata-storage.js";
import {
  createMockFileSystemService,
  createValidTokenData,
} from "./test-helpers.js";

describe("AuthSessionMetadataStorage", () => {
  const BASE_URL = "https://mcp.githits.com";

  it("returns null when metadata file does not exist", async () => {
    const storage = new AuthSessionMetadataStorage(
      createMockFileSystemService({
        exists: mock(() => Promise.resolve(false)),
      }),
      "/test/auth",
    );

    await expect(storage.load(BASE_URL)).resolves.toBeNull();
  });

  it("saves non-secret token metadata", async () => {
    const fs = createMockFileSystemService({
      exists: mock(() => Promise.resolve(false)),
    });
    const storage = new AuthSessionMetadataStorage(fs, "/test/auth");

    await storage.saveFromTokens(
      BASE_URL,
      createValidTokenData({
        accessToken: "secret-access",
        refreshToken: "secret-refresh",
        createdAt: "2026-01-01T00:00:00Z",
        expiresAt: "2026-01-01T01:00:00Z",
      }),
    );

    expect(fs.ensureDir).toHaveBeenCalledWith("/test/auth", 0o700);
    expect(fs.atomicWriteFile).toHaveBeenCalledWith(
      "/test/auth/metadata.json",
      expect.any(String),
      0o600,
    );
    const calls = (fs.atomicWriteFile as ReturnType<typeof mock>).mock.calls;
    const written = JSON.parse(calls[0]?.[1] as string);
    expect(written.sessions[BASE_URL]).toMatchObject({
      createdAt: "2026-01-01T00:00:00Z",
      expiresAt: "2026-01-01T01:00:00Z",
    });
    expect(JSON.stringify(written)).not.toContain("secret-access");
    expect(JSON.stringify(written)).not.toContain("secret-refresh");
  });

  it("loads metadata with normalized base URL", async () => {
    const metadata = {
      version: 1,
      sessions: {
        [BASE_URL]: {
          createdAt: "2026-01-01T00:00:00Z",
          expiresAt: null,
          updatedAt: "2026-01-01T00:00:00Z",
        },
      },
    };
    const storage = new AuthSessionMetadataStorage(
      createMockFileSystemService({
        exists: mock(() => Promise.resolve(true)),
        readFile: mock(() => Promise.resolve(JSON.stringify(metadata))),
      }),
      "/test/auth",
    );

    await expect(storage.load(`${BASE_URL}/`)).resolves.toEqual(
      metadata.sessions[BASE_URL],
    );
  });

  it("returns null for malformed metadata entries", async () => {
    const metadata = {
      version: 1,
      sessions: {
        [BASE_URL]: {
          createdAt: "2026-01-01T00:00:00Z",
          expiresAt: null,
        },
      },
    };
    const storage = new AuthSessionMetadataStorage(
      createMockFileSystemService({
        exists: mock(() => Promise.resolve(true)),
        readFile: mock(() => Promise.resolve(JSON.stringify(metadata))),
      }),
      "/test/auth",
    );

    await expect(storage.load(BASE_URL)).resolves.toBeNull();
  });

  it("requires readable metadata when confirming explicit logout", async () => {
    const fs = createMockFileSystemService({
      readFile: mock(async () => "{truncated"),
    });
    const storage = new AuthSessionMetadataStorage(fs, "/test/auth");

    await expect(
      storage.clear(BASE_URL, { confirmPlaintextRemoval: true }),
    ).rejects.toThrow(/metadata.json.*valid and writable/);
    expect(fs.atomicWriteFile).not.toHaveBeenCalled();
    expect(fs.deleteFile).not.toHaveBeenCalled();
  });

  it("clears the metadata file when last session is removed", async () => {
    const metadata = {
      version: 1,
      sessions: {
        [BASE_URL]: {
          createdAt: "2026-01-01T00:00:00Z",
          expiresAt: null,
          updatedAt: "2026-01-01T00:00:00Z",
        },
      },
    };
    const fs = createMockFileSystemService({
      exists: mock(() => Promise.resolve(true)),
      readFile: mock(() => Promise.resolve(JSON.stringify(metadata))),
    });
    const storage = new AuthSessionMetadataStorage(fs, "/test/auth");

    await storage.clear(BASE_URL);

    expect(fs.deleteFile).toHaveBeenCalledWith("/test/auth/metadata.json");
  });

  it("securely rewrites metadata when another session remains", async () => {
    const otherUrl = "https://other.githits.com";
    const metadata = {
      version: 1,
      sessions: {
        [BASE_URL]: {
          createdAt: "2026-01-01T00:00:00Z",
          expiresAt: null,
          updatedAt: "2026-01-01T00:00:00Z",
        },
        [otherUrl]: {
          createdAt: "2026-01-02T00:00:00Z",
          expiresAt: null,
          updatedAt: "2026-01-02T00:00:00Z",
        },
      },
    };
    const fs = createMockFileSystemService({
      exists: mock(() => Promise.resolve(true)),
      readFile: mock(() => Promise.resolve(JSON.stringify(metadata))),
    });
    const storage = new AuthSessionMetadataStorage(fs, "/test/auth");

    await storage.clear(BASE_URL);

    expect(fs.atomicWriteFile).toHaveBeenCalledWith(
      "/test/auth/metadata.json",
      expect.any(String),
      0o600,
    );
    const written = JSON.parse(
      (fs.atomicWriteFile as ReturnType<typeof mock>).mock
        .calls[0]?.[1] as string,
    );
    expect(written.sessions[BASE_URL]).toBeUndefined();
    expect(written.sessions[otherUrl]).toBeDefined();
  });
});

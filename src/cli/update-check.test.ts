import { describe, expect, it, mock } from "bun:test";
import {
  createMockFileSystemService,
  createMockUpdateCheckService,
} from "../services/test-helpers.js";
import { NpmRegistryUpdateCheckService } from "../services/update-check-service.js";
import {
  enforceCachedRequiredUpdateForInvocation,
  runWithUpdateCheckFlush,
  startUpdateChecksForInvocation,
} from "./update-check.js";

const interactive = {
  args: ["pkg", "info", "npm:express"],
  env: {},
  stderrIsTTY: true,
  stdinIsTTY: true,
  stdoutIsTTY: true,
};

describe("update-check CLI orchestration", () => {
  it("starts a cancellable update check task", async () => {
    let aborted = false;
    const service = createMockUpdateCheckService({
      checkForUpdate: mock((signal?: AbortSignal, _checked?: () => void) => {
        signal?.addEventListener("abort", () => {
          aborted = true;
        });
        return Promise.resolve(undefined);
      }),
    });

    const task = startUpdateChecksForInvocation({
      ...interactive,
      createService: () => service,
    });
    if (!task) throw new Error("Expected an update check task");
    task.abort();
    await task.promise;

    expect(service.checkForUpdate).toHaveBeenCalledWith(
      expect.any(AbortSignal),
      expect.any(Function),
    );
    expect(aborted).toBe(true);
  });

  it("prints completed notices to stderr", async () => {
    const service = createMockUpdateCheckService({
      checkForUpdate: mock(() =>
        Promise.resolve({
          currentVersion: "0.2.0",
          latestVersion: "0.3.0",
          updateCommand: "npm i -g githits@latest",
        }),
      ),
    });
    const stderr = { write: mock(() => undefined) };
    const task = startUpdateChecksForInvocation({
      ...interactive,
      createService: () => service,
    });

    await runWithUpdateCheckFlush(async () => {}, task, {
      stderr,
      timeoutMs: 50,
    });

    expect(stderr.write).toHaveBeenCalledWith(
      "Update available: githits 0.2.0 -> 0.3.0\nRun: npm i -g githits@latest\n",
    );
  });

  it("does not write when no notice is returned", async () => {
    const service = createMockUpdateCheckService();
    const stderr = { write: mock(() => undefined) };
    const task = startUpdateChecksForInvocation({
      ...interactive,
      createService: () => service,
    });

    await runWithUpdateCheckFlush(async () => {}, task, {
      stderr,
      timeoutMs: 50,
    });

    expect(stderr.write).not.toHaveBeenCalled();
  });

  it("aborts pending checks after the post-command budget", async () => {
    let aborted = false;
    const service = createMockUpdateCheckService({
      checkForUpdate: mock(
        (signal?: AbortSignal) =>
          new Promise<undefined>((resolve) => {
            signal?.addEventListener("abort", () => {
              aborted = true;
              resolve(undefined);
            });
          }),
      ),
    });
    const stderr = { write: mock(() => undefined) };
    const task = startUpdateChecksForInvocation({
      ...interactive,
      createService: () => service,
    });

    await runWithUpdateCheckFlush(async () => {}, task, {
      stderr,
      timeoutMs: 0,
    });

    expect(aborted).toBe(true);
    expect(stderr.write).not.toHaveBeenCalled();
  });

  it("does not start an update check task for help", () => {
    const createService = mock(() => createMockUpdateCheckService());

    const task = startUpdateChecksForInvocation({
      ...interactive,
      args: ["--help"],
      createService,
    });

    expect(task).toBeUndefined();
    expect(createService).not.toHaveBeenCalled();
  });

  it.each([
    { name: "MCP stdio", args: ["mcp", "start"] },
    { name: "JSON", args: ["pkg", "info", "--json"] },
  ])("flushes only the installed-version check for $name", async ({ args }) => {
    const service = createMockUpdateCheckService({
      refreshRequiredUpdateStatus: mock(() => Promise.resolve()),
    });
    const task = startUpdateChecksForInvocation({
      ...interactive,
      args: [...args],
      createService: () => service,
    });
    const stderr = { write: mock(() => undefined) };

    await runWithUpdateCheckFlush(async () => {}, task, {
      stderr,
      timeoutMs: 50,
    });

    expect(service.refreshRequiredUpdateStatus).toHaveBeenCalledWith(
      expect.any(AbortSignal),
    );
    expect(service.checkForUpdate).not.toHaveBeenCalled();
    expect(stderr.write).not.toHaveBeenCalled();
  });

  it("saves both npm records with one installed-version lookup", async () => {
    const fs = createMockFileSystemService({
      exists: mock(() => Promise.resolve(false)),
    });
    const latestStarted = Promise.withResolvers<void>();
    const latestResponse = Promise.withResolvers<Response>();
    const fetcher = mock((input: string | URL | Request) => {
      if (String(input).endsWith("/dist-tags")) {
        latestStarted.resolve();
        return latestResponse.promise;
      }
      return Promise.resolve(Response.json({ deprecated: "Retired release" }));
    });
    const createService = mock(
      () =>
        new NpmRegistryUpdateCheckService({
          currentVersion: "0.2.0",
          fileSystemService: fs,
          fetcher,
          env: {},
        }),
    );
    const stderr = { write: mock(() => undefined) };
    const task = startUpdateChecksForInvocation({
      ...interactive,
      createService,
    });

    await runWithUpdateCheckFlush(
      async () => {
        await latestStarted.promise;
        expect(fs.atomicWriteFile).toHaveBeenLastCalledWith(
          expect.any(String),
          expect.stringContaining('"deprecatedReason": "Retired release"'),
        );
        latestResponse.resolve(Response.json({ latest: "0.3.0" }));
      },
      task,
      { stderr },
    );

    expect(createService).toHaveBeenCalledTimes(1);
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
      "https://registry.npmjs.org/githits/0.2.0",
      "https://registry.npmjs.org/-/package/githits/dist-tags",
    ]);
    const writes = (fs.atomicWriteFile as ReturnType<typeof mock>).mock.calls;
    expect(JSON.parse(writes.at(-1)?.[1] as string)).toMatchObject({
      latestVersion: "0.3.0",
      currentVersionStatus: {
        version: "0.2.0",
        deprecatedReason: "Retired release",
      },
    });
    expect(stderr.write).toHaveBeenCalledTimes(1);
    expect(stderr.write).toHaveBeenCalledWith(
      "Update available: githits 0.2.0 -> 0.3.0\nRun: npm i -g githits@latest\n",
    );
  });

  it("keeps cached update errors in text when --json is an operand", async () => {
    const service = createMockUpdateCheckService({
      getRequiredUpdateNotice: mock(() =>
        Promise.resolve({
          currentVersion: "0.2.0",
          latestKnownVersion: "0.3.0",
          reason: "Backend protocol changed",
          updateCommand: "npm i -g githits@latest",
        }),
      ),
    });
    const stderr = { write: mock(() => undefined) };
    const exit = mock((code: number) => {
      throw new Error(`exit ${code}`);
    }) as (code: number) => never;

    await expect(
      enforceCachedRequiredUpdateForInvocation({
        args: ["example", "--", "--json"],
        env: {},
        createService: () => service,
        stderr,
        exit,
      }),
    ).rejects.toThrow("exit 1");

    expect(stderr.write).toHaveBeenCalledWith(
      "Update required: Backend protocol changed\n\nInstalled githits 0.2.0 is no longer supported.\nLatest known version: 0.3.0\nUpdate with:\n  npm i -g githits@latest\n",
    );
  });

  it("enforces cached required update with JSON output", async () => {
    const service = createMockUpdateCheckService({
      getRequiredUpdateNotice: mock(() =>
        Promise.resolve({
          currentVersion: "0.2.0",
          latestKnownVersion: "0.3.0",
          reason: "Backend protocol changed",
          updateCommand: "npm i -g githits@latest",
        }),
      ),
    });
    const stderr = { write: mock(() => undefined) };
    const exit = mock((code: number) => {
      throw new Error(`exit ${code}`);
    }) as (code: number) => never;

    await expect(
      enforceCachedRequiredUpdateForInvocation({
        args: ["pkg", "info", "npm:express", "--json"],
        env: {},
        createService: () => service,
        stderr,
        exit,
      }),
    ).rejects.toThrow("exit 1");

    const payload = JSON.parse(
      (stderr.write as ReturnType<typeof mock>).mock.calls[0]?.[0] as string,
    );
    expect(payload).toEqual({
      error: "Update required: Backend protocol changed",
      code: "UPDATE_REQUIRED",
      retryable: false,
      details: {
        currentVersion: "0.2.0",
        latestKnownVersion: "0.3.0",
        updateCommand: "npm i -g githits@latest",
        reason: "Backend protocol changed",
      },
    });
  });

  it("does not enforce cached required update for help", async () => {
    const createService = mock(() => createMockUpdateCheckService());
    const stderr = { write: mock(() => undefined) };
    const exit = mock(() => {
      throw new Error("exit");
    }) as (code: number) => never;

    await enforceCachedRequiredUpdateForInvocation({
      args: ["--help"],
      env: {},
      createService,
      stderr,
      exit,
    });

    expect(createService).not.toHaveBeenCalled();
    expect(stderr.write).not.toHaveBeenCalled();
  });

  it("flushes update notices when the wrapped action throws", async () => {
    const service = createMockUpdateCheckService({
      checkForUpdate: mock(() =>
        Promise.resolve({
          currentVersion: "0.2.0",
          latestVersion: "0.3.0",
          updateCommand: "npm i -g githits@latest",
        }),
      ),
    });
    const stderr = { write: mock(() => undefined) };
    const task = startUpdateChecksForInvocation({
      ...interactive,
      createService: () => service,
    });
    const error = new Error("command failed");

    await expect(
      runWithUpdateCheckFlush(
        async () => {
          throw error;
        },
        task,
        { stderr, timeoutMs: 50 },
      ),
    ).rejects.toBe(error);

    expect(stderr.write).toHaveBeenCalledWith(
      "Update available: githits 0.2.0 -> 0.3.0\nRun: npm i -g githits@latest\n",
    );
  });
});

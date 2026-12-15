import { deepStrictEqual, ok } from "node:assert";
import { join } from "node:path";
import {
  AuthStorageImpl,
  type TokenData,
} from "../src/services/auth-storage.ts";
import { FileSystemServiceImpl } from "../src/services/filesystem-service.ts";
import { LockedAuthStorage } from "../src/services/locked-auth-storage.ts";
import { withMcpClient } from "./mcp-call.ts";
import { createIsolatedSmokeEnvironment } from "./smoke-environment.ts";
import { appendCliArgs, type CliLaunchTarget } from "./smoke-launch-target.ts";

const SMOKE_TIMEOUT_MS = 8_000;

const token: TokenData = {
  accessToken: "fake-access",
  refreshToken: "fake-refresh",
  expiresAt: null,
  createdAt: "2025-01-02T03:04:05.000Z",
};

class FixtureFileSystem extends FileSystemServiceImpl {
  constructor(private readonly home: string) {
    super();
  }

  override getHomeDir(): string {
    return this.home;
  }
}

export async function runAuthSmokeCommand(
  target: CliLaunchTarget,
  env: Record<string, string>,
  args = ["auth", "status"],
): Promise<{ stdout: string; stderr: string; exitCode: number }> {
  const proc = Bun.spawn(appendCliArgs(target, args), {
    cwd: env.HOME,
    env,
    stdout: "pipe",
    stderr: "pipe",
    signal: AbortSignal.timeout(SMOKE_TIMEOUT_MS),
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { stdout, stderr, exitCode };
}

export async function runAuthLifecycleSmoke(
  native: CliLaunchTarget,
  typescript: CliLaunchTarget,
): Promise<void> {
  const isolated = createIsolatedSmokeEnvironment("githits-auth-interop-");
  const configRoot =
    process.platform === "win32"
      ? isolated.env.APPDATA
      : isolated.env.XDG_CONFIG_HOME;
  ok(configRoot, "Expected an isolated config root");
  const authDir = join(configRoot, "githits", "auth");
  const fs = new FixtureFileSystem(isolated.root);
  const storage = new AuthStorageImpl(fs, authDir);
  const locking = new LockedAuthStorage(storage, fs, {
    lockTimeoutMs: SMOKE_TIMEOUT_MS,
  });
  function gateRefresh() {
    return {
      entered: Promise.withResolvers<void>(),
      released: Promise.withResolvers<void>(),
    };
  }
  let pending: ReturnType<typeof gateRefresh> | undefined;
  let discoveryFailure: (() => Response) | undefined;
  let failure: (() => Response) | undefined;
  const oauth = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request): Promise<Response> {
      const current = new URL(request.url);
      if (current.pathname === "/.well-known/oauth-authorization-server") {
        if (discoveryFailure) return discoveryFailure();
        return Response.json({
          authorization_endpoint: new URL("/authorize", current),
          registration_endpoint: new URL("/register", current),
          token_endpoint: new URL("/token", current),
        });
      }
      if (current.pathname === "/token" && request.method === "POST") {
        const form = await request.text();
        ok(form.includes("refresh_token=fake-refresh"));
        if (failure) return failure();
        if (pending) {
          pending.entered.resolve();
          await pending.released.promise;
        }
        return Response.json({
          access_token: "fake-renewed-access",
          expires_in: 9000,
        });
      }
      return new Response(null, { status: 404 });
    },
  });
  const scope = oauth.url.origin;
  const env = {
    ...isolated.env,
    GITHITS_MCP_URL: scope,
    GITHITS_PUBLIC_API_URL: "http://127.0.0.1:1",
  };
  async function seed(expired: boolean): Promise<void> {
    await storage.saveTokens(scope, {
      ...token,
      expiresAt: expired ? token.createdAt : null,
    });
    await storage.saveClient(scope, {
      clientId: "fake-app",
      clientSecret: "fake-client-secret",
      redirectUri: "http://127.0.0.1:1",
      registeredAt: token.createdAt,
    });
  }

  async function compareToken(
    environment: Record<string, string>,
    expected?: string,
    expired = false,
  ): Promise<void> {
    const args = ["auth", "token"];
    if (expired) await seed(true);
    const baseline = await runAuthSmokeCommand(typescript, environment, args);
    if (expected === undefined) {
      deepStrictEqual(baseline.exitCode, 1);
      deepStrictEqual(baseline.stdout, "");
      ok(baseline.stderr.startsWith("Authentication required to print token."));
    } else {
      deepStrictEqual(baseline, {
        exitCode: 0,
        stdout: `${expected}\n`,
        stderr: "",
      });
    }
    if (expired) await seed(true);
    deepStrictEqual(
      await runAuthSmokeCommand(native, environment, args),
      baseline,
    );
  }

  try {
    await compareToken(env);
    deepStrictEqual(
      await runAuthSmokeCommand(native, env),
      await runAuthSmokeCommand(typescript, env),
    );
    const envToken = {
      ...env,
      GITHITS_API_TOKEN: "fake-env-secret",
      GITHITS_AUTH_STORAGE: "invalid",
    };
    deepStrictEqual(
      await runAuthSmokeCommand(native, envToken),
      await runAuthSmokeCommand(typescript, envToken),
    );
    await compareToken(envToken, envToken.GITHITS_API_TOKEN);
    await seed(false);
    await compareToken(env, token.accessToken);
    deepStrictEqual(
      await runAuthSmokeCommand(native, env),
      await runAuthSmokeCommand(typescript, env),
    );
    await compareToken(env, "fake-renewed-access", true);
    await seed(true);
    const baseline = await runAuthSmokeCommand(typescript, env);
    await seed(true);
    deepStrictEqual(await runAuthSmokeCommand(native, env), baseline);

    const incomplete =
      "The GitHits sign-in service returned an incomplete response.\n\nIf this keeps happening, contact support@githits.com.\n";
    for (const [response, expected, discovery] of [
      [
        () => new Response(null, { status: 503 }),
        "The GitHits sign-in service returned HTTP 503.\n\nTry again.\n",
        true,
      ],
      [
        () => new Response("private fixture", { status: 503 }),
        "Could not refresh your GitHits sign-in: the sign-in service returned HTTP 503.\n\nTry again.\n",
      ],
      [
        () => new Response(null, { status: 504 }),
        "The GitHits sign-in service did not respond in time.\n\nTry again.\n",
      ],
      [
        () =>
          new Response(null, { status: 429, headers: { "Retry-After": "7" } }),
        "Too many GitHits sign-in requests. Try again in 7 seconds.\n",
      ],
      ...[
        ["not-a-url", "an invalid URL"],
        ["http://example.test", "an insecure URL"],
        ["https://fixture@example.test", "a URL with a user name or password"],
      ].map(
        ([url, reason]) =>
          [
            () =>
              Response.json({
                authorization_endpoint: url,
                registration_endpoint: url,
                token_endpoint: url,
              }),
            `The GitHits sign-in service returned ${reason}.\n\nIf this keeps happening, contact support@githits.com.\n`,
            true,
          ] as const,
      ),
      // JSON.parse keeps the last value when discovery repeats an endpoint.
      [
        () =>
          new Response(
            '{"authorization_endpoint":"https://example.test","authorization_endpoint":"not-a-url","registration_endpoint":"https://example.test","token_endpoint":"https://example.test"}',
          ),
        "The GitHits sign-in service returned an invalid URL.\n\nIf this keeps happening, contact support@githits.com.\n",
        true,
      ],
      [() => new Response("invalid JSON"), incomplete, true],
      [() => new Response("invalid JSON"), incomplete],
      [() => Response.json({ access_token: "invalidéheader" }), incomplete],
      [
        () =>
          new Response(
            new Uint8Array([
              ...new TextEncoder().encode(
                '{"access_token":"fixture","refresh_token":"',
              ),
              0xff,
              0x22,
              0x7d,
            ]),
          ),
        incomplete,
      ],
      [() => Response.json({}), incomplete, true],
      [() => Response.json({}), incomplete],
    ] as const) {
      discoveryFailure = discovery ? response : undefined;
      failure = discovery ? undefined : response;
      for (const target of [typescript, native]) {
        await seed(true);
        const before = await storage.loadTokens(scope);
        deepStrictEqual(
          await runAuthSmokeCommand(target, env, ["auth", "token"]),
          {
            exitCode: 1,
            stdout: "",
            stderr: expected,
          },
        );
        deepStrictEqual(await storage.loadTokens(scope), before);
      }
    }
    failure = () => Response.json({ error: "invalid_grant" }, { status: 400 });
    await compareToken(env, undefined, true);
    failure = () => new Response(null, { status: 503 });
    for (const locale of ["en_US.UTF-8", "en_GB.UTF-8", "fi_FI.UTF-8"]) {
      await seed(true);
      const local = { ...env, LC_ALL: locale, TZ: "UTC" };
      deepStrictEqual(
        await runAuthSmokeCommand(native, local),
        await runAuthSmokeCommand(typescript, local),
      );
    }
    if (process.platform !== "win32") {
      for (const allLocales of [undefined, "", "C.UTF-8"]) {
        await seed(true);
        const local: Record<string, string> = {
          ...env,
          LC_MESSAGES: "fi_FI.UTF-8",
          LC_CTYPE: "en_GB.UTF-8",
          LANG: "en_US.UTF-8",
          TZ: "UTC",
        };
        if (allLocales === undefined) delete local.LC_ALL;
        else local.LC_ALL = allLocales;
        deepStrictEqual(
          await runAuthSmokeCommand(native, local),
          await runAuthSmokeCommand(typescript, local),
        );
      }
    }
    failure = undefined;

    // Keep Rust's normal refresh transaction open while TypeScript attempts
    // a write to the same credential file through its actual auth lock.
    await seed(true);
    pending = gateRefresh();
    const rust = runAuthSmokeCommand(native, env);
    const waiting = await Promise.race([
      pending.entered.promise.then(() => true),
      rust.then(() => false),
    ]);
    ok(waiting, "Rust should reach the fake refresh endpoint");
    let typescriptWrote = false;
    const typescriptWrite = locking.withAuthStorageLock(async () => {
      await storage.saveTokens(scope, {
        ...token,
        accessToken: "fake-typescript-writer",
      });
      typescriptWrote = true;
    });
    try {
      await Bun.sleep(125);
      ok(!typescriptWrote, "TypeScript must wait for the Rust auth lock");
    } finally {
      pending.released.resolve();
      const [result] = await Promise.all([rust, typescriptWrite]);
      ok(result.stdout.startsWith("Authenticated (token refreshed)."));
    }
    const saved = await storage.loadTokens(scope);
    ok(
      saved?.accessToken === "fake-typescript-writer",
      "The subsequent TypeScript write must win",
    );
    await seed(true);
    const cancellationGate = gateRefresh();
    pending = cancellationGate;
    await withMcpClient(native, { env, cwd: isolated.root }, async (client) => {
      const abort = new AbortController();
      const request = client
        .callTool(
          {
            name: "pkg_info",
            arguments: { target: "npm:express" },
          },
          undefined,
          { signal: abort.signal, timeout: SMOKE_TIMEOUT_MS },
        )
        .then(
          () => "completed",
          () => "cancelled",
        );
      const entered = await Promise.race([
        cancellationGate.entered.promise.then(() => true),
        request.then(() => false),
      ]);
      ok(entered, "The cancelled call must have started the exchange");
      abort.abort();
      try {
        deepStrictEqual(await request, "cancelled");
        const quickStart = await client.callTool(
          { name: "quick_start", arguments: {} },
          undefined,
          { timeout: SMOKE_TIMEOUT_MS },
        );
        ok(!quickStart.isError);
      } finally {
        cancellationGate.released.resolve();
      }
      const deadline = Date.now() + 2_000;
      do {
        const tokens = await storage.loadTokens(scope);
        if (tokens?.accessToken === "fake-renewed-access") return;
        await Bun.sleep(20);
      } while (Date.now() < deadline);
      throw new Error(
        "Cancelling the tool must not discard a refreshed credential",
      );
    });
    console.log(
      "Auth status and token parity, shared refresh lock, and MCP cancellation passed",
    );
  } finally {
    pending?.released.resolve();
    await oauth.stop(true);
    isolated.cleanup();
  }
}

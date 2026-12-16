import { AssertionError, ok } from "node:assert";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  normalizeBaseUrl,
  type TokenData,
} from "../src/services/auth-storage.js";
import {
  ChunkingKeyringService,
  chunkKey,
  parseChunkedSentinel,
} from "../src/services/chunking-keyring-service.js";
import { KeychainAuthStorage } from "../src/services/keychain-auth-storage.js";
import { KeyringServiceImpl } from "../src/services/keyring-service.js";
import { runAuthSmokeCommand } from "./cli-smoke-auth.js";
import { createIsolatedSmokeEnvironment } from "./smoke-environment.js";
import type { CliLaunchTarget } from "./smoke-launch-target.js";

const SERVICE = "githits";
const CREATED_AT = "2025-01-02T03:04:05.000Z";
const CREATE_TEST = "auth::keychain::linux::tests::creates_keychain_smoke_item";
const initial: TokenData = {
  accessToken: "fixture-access",
  refreshToken: "fixture-refresh",
  expiresAt: null,
  createdAt: CREATED_AT,
};

function verifySecretServiceItem(account: string, present: boolean): void {
  // SearchItems returns object paths. A keyutils fallback cannot pass this check.
  const result = Bun.spawnSync([
    "gdbus",
    "call",
    "--session",
    "--dest",
    "org.freedesktop.secrets",
    "--object-path",
    "/org/freedesktop/secrets",
    "--method",
    "org.freedesktop.Secret.Service.SearchItems",
    `{'service':'${SERVICE}','username':'${account}'}`,
  ]);
  ok(result.exitCode === 0, "Could not query the private Secret Service");
  ok(
    result.stdout
      .toString()
      .includes("/org/freedesktop/secrets/collection/") === present,
    present
      ? "Fixture item absent from Secret Service"
      : "Fixture item was not removed",
  );
}

async function main(): Promise<void> {
  const [binary, creationTest, ...extra] = process.argv.slice(2);
  const windows = process.platform === "win32";
  if (windows) {
    ok(
      process.env.GITHUB_ACTIONS === "true" &&
        process.env.GITHITS_KEYCHAIN_SMOKE === "windows",
      "Windows keychain smoke writes to the real Credential Manager. Run it only on a disposable CI runner.",
    );
    ok(
      binary && !creationTest && !extra.length,
      "Expected the release CLI path",
    );
  } else {
    ok(
      process.platform === "linux" &&
        process.env.GITHITS_KEYCHAIN_SMOKE === "linux" &&
        process.env.DBUS_SESSION_BUS_ADDRESS,
      "Start Linux keychain smoke through the private D-Bus session wrapper",
    );
    ok(
      binary && creationTest && !extra.length,
      "Expected CLI and release test paths",
    );
  }

  const target: CliLaunchTarget = { kind: "native", argv: [resolve(binary)] };
  const raw = new KeyringServiceImpl();
  const storage = new KeychainAuthStorage(
    windows ? new ChunkingKeyringService(raw) : raw,
  );
  const isolated = createIsolatedSmokeEnvironment("githits-keychain-smoke-", {
    PATH: process.env.PATH,
    SystemRoot: process.env.SystemRoot,
    WINDIR: process.env.WINDIR,
    TEMP: process.env.TEMP,
    TMP: process.env.TMP,
    DBUS_SESSION_BUS_ADDRESS: process.env.DBUS_SESSION_BUS_ADDRESS,
    XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR,
    XDG_DATA_HOME: process.env.XDG_DATA_HOME,
    GITHITS_KEYCHAIN_SMOKE: process.env.GITHITS_KEYCHAIN_SMOKE,
  });
  const long = "fixture-part-".repeat(150);
  const client = {
    clientId: "fixture-client",
    clientSecret: windows ? long : "fixture-client-secret",
    redirectUri: "http://127.0.0.1:1",
    registeredAt: CREATED_AT,
  };
  const sessionPath = `/keychain-smoke/${randomUUID()}`;
  let nextAccess = "fixture-rotated-access";
  let discoveryRequests = 0;
  let tokenRequests = 0;
  let refreshRequests = 0;
  let processStartedAt: unknown;
  const oauth = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request): Promise<Response> {
      const current = new URL(request.url);
      if (
        current.pathname ===
        `${sessionPath}/.well-known/oauth-authorization-server`
      ) {
        discoveryRequests++;
        return Response.json({
          authorization_endpoint: new URL("/authorize", current),
          registration_endpoint: new URL("/register", current),
          token_endpoint: new URL("/token", current),
        });
      }
      if (current.pathname === "/token" && request.method === "POST") {
        tokenRequests++;
        const form = await request.formData();
        if (
          form.get("grant_type") !== "refresh_token" ||
          form.get("client_id") !== client.clientId ||
          form.get("client_secret") !== client.clientSecret ||
          form.get("refresh_token") !== initial.refreshToken
        ) {
          return new Response(null, { status: 400 });
        }
        if (windows) {
          const owner: { processStartedAt?: unknown } = JSON.parse(
            readFileSync(
              join(isolated.root, ".githits", "auth.lock", "owner.json"),
              "utf8",
            ),
          );
          processStartedAt = owner.processStartedAt;
        }
        refreshRequests++;
        return Response.json({
          access_token: nextAccess,
          refresh_token: "fixture-rotated-refresh",
          expires_in: 9000,
        });
      }
      return new Response(null, { status: 404 });
    },
  });
  const scope = normalizeBaseUrl(`${oauth.url.origin}${sessionPath}`);
  const createScope = `${oauth.url.origin}/keychain-smoke-create/${randomUUID()}`;
  const tokensAccount = `v1:tokens:${scope}`;
  const clientAccount = `v1:client:${scope}`;
  const knownChunks = new Set<string>();
  const env = {
    ...isolated.env,
    GITHITS_MCP_URL: scope,
    GITHITS_AUTH_STORAGE: "keychain",
    npm_lifecycle_event: "npx",
    NO_COLOR: "1",
  };

  async function chunks(account: string, expected: boolean): Promise<string[]> {
    const value = await raw.getPassword(SERVICE, account);
    ok(value !== null, "Missing Windows keychain record");
    const sentinel = parseChunkedSentinel(value);
    if (!expected) {
      ok(
        sentinel === null && value.startsWith("{"),
        "Expected a short Windows record",
      );
      return [];
    }
    ok(
      sentinel && sentinel.count > 1 && sentinel.count <= 100,
      "Expected a Windows chunked record",
    );
    const keys: string[] = [];
    for (let index = 0; index < sentinel.count; index++) {
      const key = chunkKey(account, sentinel.writeId, index);
      knownChunks.add(key);
      ok(
        (await raw.getPassword(SERVICE, key)) !== null,
        "Missing Windows credential chunk",
      );
      keys.push(key);
    }
    return keys;
  }

  async function verifyRemoved(keys: readonly string[]): Promise<void> {
    for (const key of keys) {
      ok(
        (await raw.getPassword(SERVICE, key)) === null,
        "Windows retained a retired credential chunk",
      );
      knownChunks.delete(key);
    }
  }

  async function rotate(
    step: string,
    before: string,
    after: string,
  ): Promise<void> {
    await storage.saveTokens(scope, {
      ...initial,
      accessToken: before,
      expiresAt: CREATED_AT,
    });
    const previous = windows
      ? await chunks(tokensAccount, before === long)
      : [];
    nextAccess = after;
    const discoveryBefore = discoveryRequests;
    const tokensBefore = tokenRequests;
    const requestsBefore = refreshRequests;
    const start = performance.now();
    const result = await runAuthSmokeCommand(target, env);
    if (
      result.exitCode !== 0 ||
      !result.stdout.startsWith("Authenticated (token refreshed).")
    ) {
      const observed = [
        "Token expired.",
        "Not authenticated.",
        "Authenticated.",
      ].find((headline) => result.stdout.startsWith(headline));
      // Only report fixture stage and counts. Child output can include URLs.
      throw new AssertionError({
        message: `Native refresh failed (${step}, exit ${result.exitCode}, ${Math.round(performance.now() - start)}ms, status ${observed ?? "unrecognized"}, discovery ${discoveryRequests - discoveryBefore}, token requests ${tokenRequests - tokensBefore}, accepted ${refreshRequests - requestsBefore})`,
      });
    }
    ok(
      refreshRequests === requestsBefore + 1,
      "Native refresh did not use the fixture client and token",
    );
    const tokens = await storage.loadTokens(scope);
    ok(
      tokens?.accessToken === after &&
        tokens.refreshToken === "fixture-rotated-refresh",
      "TypeScript could not read the native rotation",
    );
    if (windows) {
      ok(
        typeof processStartedAt === "string" &&
          /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{7}Z$/.test(
            processStartedAt,
          ),
        "Native Windows auth lock did not record a TypeScript-compatible process timestamp",
      );
      await chunks(tokensAccount, after === long);
    } else verifySecretServiceItem(tokensAccount, true);
    await verifyRemoved(previous);
  }

  try {
    if (creationTest) {
      const writer = Bun.spawnSync(
        [resolve(creationTest), "--exact", CREATE_TEST, "--ignored"],
        {
          env: { ...env, GITHITS_KEYCHAIN_SMOKE_NAMESPACE: createScope },
        },
      );
      ok(
        writer.exitCode === 0 && writer.stdout.toString().includes("1 passed"),
        "Native Secret Service creation test failed",
      );
      verifySecretServiceItem(`v1:tokens:${createScope}`, true);
      ok(
        (await storage.loadTokens(createScope))?.accessToken ===
          "fixture-native-create",
        "TypeScript could not read a new native Secret Service item",
      );
    }
    await storage.saveAuthSession(scope, client, initial);
    if (windows) {
      await chunks(tokensAccount, false);
      await chunks(clientAccount, true);
    } else {
      verifySecretServiceItem(tokensAccount, true);
      verifySecretServiceItem(clientAccount, true);
    }
    const status = await runAuthSmokeCommand(target, env);
    ok(
      status.exitCode === 0 && status.stdout.startsWith("Authenticated."),
      "Native CLI could not read the current TypeScript token",
    );
    ok(refreshRequests === 0, "A current token must not refresh");

    if (windows) {
      await rotate("chunked to short", long, "fixture-rotated-access");
      await rotate("short to chunked", initial.accessToken, long);
    } else {
      await rotate(
        "Secret Service",
        initial.accessToken,
        "fixture-rotated-access",
      );
    }

    const logout = await runAuthSmokeCommand(target, env, ["logout"]);
    ok(logout.exitCode === 0, "Native logout failed");
    ok(
      (await storage.loadTokens(scope)) === null &&
        (await storage.loadClient(scope)) === null,
      "Native logout did not remove both fixture records",
    );
    if (windows) await verifyRemoved([...knownChunks]);
    else {
      verifySecretServiceItem(tokensAccount, false);
      verifySecretServiceItem(clientAccount, false);
    }
    console.log(
      windows
        ? "Windows Credential Manager round trip passed for short and chunked records"
        : "Linux Secret Service creation and credential round trip passed",
    );
  } finally {
    try {
      await storage.clearAuthSession(scope);
      if (creationTest) await storage.clearTokens(createScope);
      for (const key of knownChunks) await raw.deletePassword(SERVICE, key);
    } finally {
      await oauth.stop(true);
      isolated.cleanup();
    }
  }
}

await main().catch((error: unknown) => {
  console.error(
    error instanceof AssertionError
      ? error.message
      : "Could not run the isolated keychain smoke",
  );
  process.exitCode = 1;
});

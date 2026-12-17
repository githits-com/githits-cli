import { deepStrictEqual, ok } from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { createIsolatedSmokeEnvironment } from "./smoke-environment.ts";
import { appendCliArgs, type CliLaunchTarget } from "./smoke-launch-target.ts";

// The reader treats existence as readiness. Publish the complete URL in one rename.
export const FAKE_BROWSER_SCRIPT = `#!/bin/sh
printf "%s" "$1" > "$FAKE_BROWSER_LOG.tmp" && command -p mv "$FAKE_BROWSER_LOG.tmp" "$FAKE_BROWSER_LOG"
`;

const TIMEOUT = 8_000;
const CREATED_AT = "2025-01-02T03:04:05.000Z";
const ATTRIBUTION =
  "utm_source=githits-cli&utm_medium=cli&utm_campaign=cli-auth";
const CASES = [
  { name: "fresh", seed: "none", outcome: "success", envOverride: true },
  { name: "automatic port", seed: "none", outcome: "success", automatic: true },
  {
    name: "busy saved port",
    seed: "valid",
    outcome: "success",
    force: true,
    busy: true,
  },
  {
    name: "busy saved port and failed exchange",
    seed: "valid",
    outcome: "transient",
    force: true,
    busy: true,
  },
  { name: "already authenticated", seed: "valid", outcome: "local" },
  {
    name: "invalid stored callback",
    seed: "valid",
    outcome: "success",
    force: true,
    invalidCallback: "not-a-url",
  },
  {
    name: "failed callback replacement",
    seed: "valid",
    outcome: "transient",
    force: true,
    invalidCallback: "http://127.0.0.1: 65535/callback",
  },
  { name: "forced reuse", seed: "valid", outcome: "success", force: true },
  {
    name: "changed port",
    seed: "valid",
    outcome: "success",
    force: true,
    changePort: true,
  },
  { name: "expired session", seed: "expired", outcome: "success" },
  { name: "stale registration", seed: "stale", outcome: "success" },
  { name: "consent denied", seed: "valid", outcome: "denied", force: true },
  { name: "provider error", seed: "none", outcome: "provider" },
  { name: "missing callback parameters", seed: "none", outcome: "missing" },
  { name: "bad state", seed: "none", outcome: "state" },
  {
    name: "transient exchange failure",
    seed: "valid",
    outcome: "transient",
    force: true,
  },
  { name: "rejected client", seed: "valid", outcome: "rejected", force: true },
  {
    name: "rejected client with overlapping login",
    seed: "valid",
    outcome: "overlap",
    force: true,
  },
  { name: "registration failure", seed: "none", outcome: "registration" },
  { name: "bad metadata JSON", seed: "none", outcome: "metadata" },
  {
    name: "missing metadata fields",
    seed: "none",
    outcome: "missing-metadata",
  },
  { name: "bad registration JSON", seed: "none", outcome: "registration-json" },
  {
    name: "missing registration fields",
    seed: "none",
    outcome: "missing-registration",
  },
  { name: "bad exchange JSON", seed: "none", outcome: "exchange-json" },
  { name: "oversized expiry", seed: "none", outcome: "expiry-overflow" },
  { name: "missing token fields", seed: "none", outcome: "missing-token" },
  { name: "bind failure", seed: "none", outcome: "bind" },
  { name: "storage failure", seed: "none", outcome: "storage" },
  {
    name: "token write failure after exchange",
    seed: "valid",
    outcome: "final-save",
    force: true,
    changePort: true,
  },
  { name: "invalid callback port", seed: "none", outcome: "port" },
  { name: "browser launcher", seed: "none", outcome: "browser" },
  {
    name: "browser launcher missing",
    seed: "none",
    outcome: "browser-failure",
  },
  { name: "invalid storage config", seed: "none", outcome: "config" },
  {
    name: "invalid network config with existing login",
    seed: "valid",
    outcome: "local",
    invalidEnvironment: true,
  },
  {
    name: "invalid network config before OAuth",
    seed: "none",
    outcome: "environment",
    invalidEnvironment: true,
  },
  { name: "missing callback port", seed: "none", outcome: "missing-port" },
] as const;

type LoginCase = (typeof CASES)[number];

function reservePort() {
  return Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () => new Response(null),
  });
}

function launch(
  target: CliLaunchTarget,
  args: string[],
  env: Record<string, string>,
) {
  const child = Bun.spawn(appendCliArgs(target, args), {
    cwd: env.HOME,
    env,
    stdout: "pipe",
    stderr: "pipe",
    signal: AbortSignal.timeout(TIMEOUT),
  });
  const signIn = Promise.withResolvers<string>();
  const captured = (async () => {
    const decoder = new TextDecoder();
    let output = "";
    for await (const chunk of child.stdout) {
      output += decoder.decode(chunk, { stream: true });
      const line =
        /^ {2}(http:\/\/127\.0\.0\.1:[0-9]+\/authorize\?[^\n]+)\r?\n/m.exec(
          output,
        );
      if (line?.[1]) signIn.resolve(line[1].trim());
    }
    return output + decoder.decode();
  })();
  const done = Promise.all([
    captured,
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return {
    child,
    signIn: Promise.race([signIn.promise, done.then(() => null)]),
    done,
  };
}

async function runLogin(
  target: CliLaunchTarget,
  otherTarget: CliLaunchTarget,
  scenario: LoginCase,
) {
  const { outcome, seed } = scenario;
  const isolated = createIsolatedSmokeEnvironment("githits-browser-login-");
  const env = { ...isolated.env, GITHITS_ENV: "prod" } as Record<
    string,
    string
  >;
  if ("envOverride" in scenario) env.GITHITS_API_TOKEN = "fixture-env-token";
  if ("invalidEnvironment" in scenario) env.GITHITS_ENV = "fixture-invalid";
  if (outcome === "config") env.GITHITS_AUTH_STORAGE = "fixture-invalid";
  const configRoot =
    process.platform === "win32" ? env.APPDATA : env.XDG_CONFIG_HOME;
  ok(configRoot);
  const dir = join(configRoot, "githits", "auth");
  const tokenPath = join(dir, "auth.json");
  const priorTokenPath = join(dir, "auth.fixture-backup.json");
  const reservation = reservePort();
  let port = reservation.port;
  ok(port);
  let baseCallback = `http://127.0.0.1:${port}/callback`;
  let attributed = `${baseCallback}?${ATTRIBUTION}`;
  const storedRedirect =
    "invalidCallback" in scenario
      ? scenario.invalidCallback
      : "changePort" in scenario
        ? "http://127.0.0.1:1/callback"
        : baseCallback;
  const requests: string[] = [];
  const exchanges: URLSearchParams[] = [];
  const registrations: unknown[] = [];
  const gate = Promise.withResolvers<void>();
  const exchangeStarted = Promise.withResolvers<void>();
  const oauth = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request): Promise<Response> {
      const url = new URL(request.url);
      requests.push(`${request.method} ${url.pathname}`);
      switch (url.pathname) {
        case "/.well-known/oauth-authorization-server":
          if (outcome === "missing-metadata") return Response.json({});
          if (outcome === "metadata") return new Response("broken JSON");
          return Response.json({
            authorization_endpoint: new URL(
              "/authorize?keep=existing&client_id=unused",
              url,
            ),
            registration_endpoint: new URL("/register", url),
            token_endpoint: new URL("/token", url),
          });
        case "/register":
          registrations.push(await request.json());
          if (outcome === "registration-json")
            return new Response("broken JSON");
          if (outcome === "missing-registration") return Response.json({});
          if (outcome === "registration")
            return Response.json(
              { detail: "Registration is unavailable." },
              { status: 503 },
            );
          return Response.json({
            client_id: "fixture-new-client",
            client_secret: "fixture-new-secret",
          });
        case "/token": {
          const form = new URLSearchParams(await request.text());
          exchanges.push(form);
          if (outcome === "exchange-json") return new Response("broken JSON");
          if (outcome === "missing-token") return Response.json({});
          if (outcome === "final-save") {
            // Preflight has passed. Block only the token write without
            // preventing the separate client registration write.
            renameSync(tokenPath, priorTokenPath);
            mkdirSync(tokenPath);
          }
          if (outcome === "overlap" && form.get("code") === "fixture-code") {
            exchangeStarted.resolve();
            await gate.promise;
          }
          if (outcome === "transient")
            return Response.json(
              { message: "Try again later." },
              { status: 503 },
            );
          if (
            outcome === "rejected" ||
            (outcome === "overlap" && form.get("code") === "fixture-code")
          ) {
            return Response.json(
              {
                code: 400,
                error_code: "invalid_credentials",
                msg: "Invalid client credentials",
              },
              { status: 400 },
            );
          }
          const label =
            form.get("code") === "fixture-winner" ? "winner" : "new";
          return Response.json({
            access_token: `fixture-${label}-access`,
            refresh_token: `fixture-${label}-refresh`,
            expires_in:
              outcome === "expiry-overflow" ? 1_000_000_000_000 : "3600",
          });
        }
        default:
          return new Response(null, { status: 404 });
      }
    },
  });
  const scope = oauth.url.origin;
  env.GITHITS_MCP_URL = scope;
  env.NO_COLOR = "1";
  env.LC_ALL = "en_US.UTF-8";
  env.TZ = "UTC";
  const held =
    outcome === "bind" || "busy" in scenario || "automatic" in scenario;
  if (!held) reservation.stop(true);
  const automatic =
    "invalidCallback" in scenario ||
    "busy" in scenario ||
    "automatic" in scenario;
  const oldClient = {
    clientId: "fixture-old-client",
    clientSecret: "fixture-old-secret",
    redirectUri: storedRedirect,
    registeredAt: CREATED_AT,
  };
  const oldToken = {
    accessToken: "fixture-old-access",
    refreshToken: "fixture-old-refresh",
    expiresAt: seed === "expired" ? CREATED_AT : null,
    createdAt: CREATED_AT,
  };
  if (seed !== "none") {
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "client.json"),
      JSON.stringify({ version: 1, clients: { [scope]: oldClient } }),
    );
    if (seed !== "stale")
      writeFileSync(
        tokenPath,
        JSON.stringify({ version: 1, tokens: { [scope]: oldToken } }),
      );
  }
  if (outcome === "storage") {
    // The preflight must fail before discovery when the auth directory is a file.
    mkdirSync(join(configRoot, "githits"), { recursive: true });
    writeFileSync(dir, "blocked fixture directory");
  }
  // In generic mode xdg-open still prefers a desktop URL handler over
  // BROWSER when a display is available. Keep the fixture headless.
  env.XDG_CURRENT_DESKTOP = "X-Generic";
  delete env.DISPLAY;
  delete env.WAYLAND_DISPLAY;
  const browserLog = join(isolated.root, "opened.txt");
  if (outcome === "browser") {
    env.PATH = `${isolated.root}:${env.PATH}`;
    env.FAKE_BROWSER_LOG = browserLog;
    const browser = process.platform === "darwin" ? "open" : "xdg-open";
    // The Node launcher can use its bundled xdg-open instead of searching PATH.
    env.BROWSER = join(isolated.root, browser);
    writeFileSync(env.BROWSER, FAKE_BROWSER_SCRIPT, { mode: 0o700 });
  }
  if (outcome === "browser-failure") {
    // A version-manager shim may depend on the HOME and PATH we are isolating.
    const node = execFileSync("node", ["-p", "process.execPath"], {
      encoding: "utf8",
    }).trim();
    symlinkSync(node, join(isolated.root, "node"));
    env.PATH = isolated.root;
    env.BROWSER = join(isolated.root, "missing-browser");
  }
  const options =
    outcome === "missing-port"
      ? ["login", "--port"]
      : ["login", "--port", outcome === "port" ? "210001" : String(port)];
  if (
    automatic ||
    ((seed === "valid" || seed === "expired") && !("changePort" in scenario))
  ) {
    options.splice(1);
  }
  if (!["browser", "browser-failure", "missing-port"].includes(outcome))
    options.push("--no-browser");
  if ("force" in scenario) options.push("--force");
  const children: ReturnType<typeof launch>[] = [];
  let winnerRedirect: string | undefined;
  let page: string | null = null;
  let pageStatus: number | null = null;
  try {
    const current = launch(target, options, env);
    children.push(current);
    const authorization = await current.signIn;
    const callbackNeeded = ![
      "local",
      "registration",
      "metadata",
      "missing-metadata",
      "registration-json",
      "missing-registration",
      "bind",
      "storage",
      "port",
      "config",
      "environment",
      "missing-port",
    ].includes(outcome);
    deepStrictEqual(
      Boolean(authorization),
      callbackNeeded,
      `${scenario.name} should ${callbackNeeded ? "print" : "omit"} a sign-in URL`,
    );
    if (authorization) {
      const url = new URL(authorization);
      if (automatic) {
        const callback = new URL(url.searchParams.get("redirect_uri") ?? "");
        port = Number(callback.port);
        ok(port > 0 && port <= 65535);
        if (held) ok(port !== reservation.port);
        baseCallback = `http://127.0.0.1:${port}/callback`;
        attributed = `${baseCallback}?${ATTRIBUTION}`;
        deepStrictEqual(registrations.length, 1);
      }
      const reused =
        !automatic &&
        (seed === "valid" || seed === "expired") &&
        !("changePort" in scenario);
      deepStrictEqual(
        [...url.searchParams.keys()],
        [
          "keep",
          "client_id",
          "response_type",
          "redirect_uri",
          "state",
          "code_challenge",
          "code_challenge_method",
        ],
      );
      deepStrictEqual(url.searchParams.get("keep"), "existing");
      deepStrictEqual(url.searchParams.get("response_type"), "code");
      deepStrictEqual(
        url.searchParams.get("client_id"),
        reused ? "fixture-old-client" : "fixture-new-client",
      );
      deepStrictEqual(url.searchParams.get("redirect_uri"), attributed);
      deepStrictEqual(url.searchParams.get("code_challenge_method"), "S256");
      const state = url.searchParams.get("state");
      ok(state && /^[0-9a-f]{64}$/.test(state));
      if (outcome === "browser") {
        const deadline = Date.now() + 2_000;
        while (!existsSync(browserLog) && Date.now() < deadline)
          await Bun.sleep(10);
        deepStrictEqual(readFileSync(browserLog, "utf8"), authorization);
      }
      const signal = AbortSignal.timeout(TIMEOUT);
      const request = (path: string) =>
        fetch(new URL(path, baseCallback), { signal });
      deepStrictEqual((await request("/favicon.ico")).status, 204);
      const wrong = await request("/wrong");
      deepStrictEqual(wrong.status, 404);
      const wrongPage = await wrong.text();
      ok(wrongPage.includes("Invalid callback path."));
      const callback = new URL(attributed);
      if (outcome === "denied" || outcome === "provider") {
        callback.searchParams.set(
          "error",
          outcome === "denied" ? "access_denied" : "fixture_error",
        );
        callback.searchParams.set(
          "error_description",
          outcome === "denied"
            ? "User cancelled."
            : "<markup> & {{copyScript}} and $&",
        );
      } else if (outcome !== "missing") {
        callback.searchParams.set(
          "state",
          outcome === "state" ? "wrong-state" : state,
        );
        callback.searchParams.set("code", "fixture-code");
      }
      const response = await fetch(callback, { signal });
      pageStatus = response.status;
      deepStrictEqual(
        response.headers.get("content-type"),
        "text/html; charset=utf-8",
      );
      page = `${wrongPage}\n${await response.text()}`;
      if (outcome === "overlap") {
        await Promise.race([
          exchangeStarted.promise,
          current.done.then(() => {
            throw new Error("First login did not reach exchange");
          }),
        ]);
        const other = reservePort();
        const otherPort = other.port;
        ok(otherPort);
        other.stop(true);
        const winner = launch(
          target,
          ["login", "--force", "--no-browser", "--port", String(otherPort)],
          env,
        );
        children.push(winner);
        const link = await winner.signIn;
        ok(link);
        const next = new URL(link);
        const winCallback = new URL(
          next.searchParams.get("redirect_uri") ?? "",
        );
        winnerRedirect = winCallback.origin + winCallback.pathname;
        winCallback.searchParams.set(
          "state",
          next.searchParams.get("state") ?? "",
        );
        winCallback.searchParams.set("code", "fixture-winner");
        const winPage = await fetch(winCallback, { signal });
        deepStrictEqual(winPage.status, 200);
        await winPage.text();
        deepStrictEqual((await winner.done)[2], 0);
        gate.resolve();
      }
      // Exchange may still be starting just after the browser receives its page.
      await current.done;
      const form = exchanges[0];
      if (form) {
        deepStrictEqual(form.get("grant_type"), "authorization_code");
        deepStrictEqual(
          form.get("client_id"),
          url.searchParams.get("client_id"),
        );
        deepStrictEqual(
          form.get("client_secret"),
          reused ? "fixture-old-secret" : "fixture-new-secret",
        );
        deepStrictEqual(form.get("code"), "fixture-code");
        deepStrictEqual(form.get("redirect_uri"), attributed);
        const verifier = form.get("code_verifier");
        ok(verifier && /^[\w-]{43}$/.test(verifier));
        deepStrictEqual(
          url.searchParams.get("code_challenge"),
          createHash("sha256").update(verifier).digest("base64url"),
        );
      }
    }
    const [stdout, stderr, status] = await current.done;
    deepStrictEqual(
      status,
      ["success", "local", "browser", "browser-failure"].includes(outcome)
        ? 0
        : 1,
      `${scenario.name} exit status`,
    );
    if (
      [
        "metadata",
        "missing-metadata",
        "registration-json",
        "missing-registration",
        "exchange-json",
        "expiry-overflow",
        "missing-token",
      ].includes(outcome)
    ) {
      const prefix = callbackNeeded
        ? "Could not finish sign-in: "
        : "Could not start sign-in: ";
      deepStrictEqual(
        stderr.replaceAll("\r\n", "\n"),
        `${prefix}The GitHits sign-in service returned an incomplete response.\n\nIf this keeps happening, contact support@githits.com.\n`,
      );
      ok(!stdout.includes("Recovery steps:"));
    }
    if (outcome === "final-save") {
      deepStrictEqual(requests, [
        "GET /.well-known/oauth-authorization-server",
        "POST /register",
        "POST /token",
      ]);
      ok(!stdout.includes("Recovery steps:"));
      rmdirSync(tokenPath);
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (!entry.isFile()) continue;
        const contents = readFileSync(join(dir, entry.name), "utf8");
        ok(!contents.includes("fixture-new-access"));
        ok(!contents.includes("fixture-new-refresh"));
      }
      renameSync(priorTokenPath, tokenPath);
    }
    if (
      [
        "fresh",
        "forced reuse",
        "changed port",
        "expired session",
        "stale registration",
        "browser launcher",
        "browser launcher missing",
        "transient exchange failure",
        "rejected client",
        "rejected client with overlapping login",
      ].includes(scenario.name)
    )
      ok(exchanges.length > 0);
    for (const secret of [
      "fixture-env-token",
      "fixture-old-secret",
      "fixture-new-secret",
      "fixture-code",
      "fixture-new-access",
      "fixture-new-refresh",
    ]) {
      ok(
        !`${stdout}${stderr}`.includes(secret),
        "Login output must keep fixture secrets private",
      );
    }
    if (outcome === "bind" && target.kind === "native") {
      deepStrictEqual(
        stderr.replaceAll("\r\n", "\n").trim(),
        `Port ${port} is already in use.\n\nChoose a different --port or omit it to let GitHits choose a free port.`,
      );
    }
    const registration = registrations[0];
    if (registration) {
      const redirect = winnerRedirect ?? baseCallback;
      deepStrictEqual(registration, {
        client_name: "GitHits CLI",
        redirect_uris: [redirect, `${redirect}?${ATTRIBUTION}`],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "client_secret_post",
      });
    }
    const read = (file: string, field: string) => {
      const path = join(dir, file);
      if (!existsSync(path)) return null;
      const json = JSON.parse(readFileSync(path, "utf8"));
      ok(
        !Object.keys(json[field]).some((key) =>
          key.endsWith("/__githits_storage_probe__"),
        ),
      );
      return json[field][scope] ?? null;
    };
    const stored = read("auth.json", "tokens");
    const client = read("client.json", "clients");
    if (outcome === "transient" || outcome === "denied") {
      deepStrictEqual(stored, oldToken);
      deepStrictEqual(client, oldClient);
    } else if (outcome === "final-save") {
      deepStrictEqual(stored, oldToken);
      deepStrictEqual(client.clientId, "fixture-new-client");
      deepStrictEqual(client.redirectUri, baseCallback);
    } else if (outcome === "rejected") {
      deepStrictEqual(stored, oldToken);
      deepStrictEqual(client, null);
    } else if (outcome === "overlap") {
      deepStrictEqual(stored.accessToken, "fixture-winner-access");
      deepStrictEqual(client.clientId, "fixture-new-client");
    } else if (["success", "browser", "browser-failure"].includes(outcome)) {
      if (automatic) {
        deepStrictEqual(client.clientId, "fixture-new-client");
        deepStrictEqual(client.redirectUri, baseCallback);
      }
      deepStrictEqual(stored.accessToken, "fixture-new-access");
      ok(
        Math.abs(
          Date.parse(stored.expiresAt) -
            Date.parse(stored.createdAt) -
            3_600_000,
        ) <= 5,
      );
      const otherEnv = { ...env };
      delete otherEnv.GITHITS_API_TOKEN;
      const interop = launch(otherTarget, ["login", "--no-browser"], otherEnv);
      children.push(interop);
      const [interopOut, interopErr, interopExit] = await interop.done;
      deepStrictEqual(interopExit, 0);
      deepStrictEqual(interopErr, "");
      deepStrictEqual(
        interopOut.replaceAll("\r\n", "\n"),
        "Already logged in.\n\nYou're ready to use GitHits.\n",
      );
    }
    read("metadata.json", "sessions");
    const normalize = (text: string) =>
      text
        .replace(
          /http:\/\/127\.0\.0\.1:\d+\/authorize\?[^\r\n]+/g,
          "<sign-in URL>",
        )
        .replaceAll(`127.0.0.1:${port}`, "127.0.0.1:<callback port>")
        .replaceAll(`ssh -N -L ${port}:`, "ssh -N -L <callback port>:")
        .replaceAll("\r\n", "\n");
    return {
      status,
      stdout: normalize(stdout),
      stderr: normalize(stderr),
      page,
      pageStatus,
      requests,
      stored: stored
        ? {
            client: client?.clientId ?? null,
            access: stored.accessToken,
            refresh: stored.refreshToken,
          }
        : null,
    };
  } finally {
    gate.resolve();
    for (const { child, done } of children) {
      if (child.exitCode === null) child.kill();
      await done;
    }
    if (held) reservation.stop(true);
    oauth.stop(true);
    isolated.cleanup();
  }
}

export async function runLoginSmoke(
  native: CliLaunchTarget,
  typescript: CliLaunchTarget,
): Promise<void> {
  for (const scenario of CASES) {
    if (
      ["browser", "browser-failure"].includes(scenario.outcome) &&
      process.platform === "win32"
    )
      continue;
    if ("busy" in scenario || "automatic" in scenario) {
      await runLogin(native, typescript, scenario);
      continue;
    }
    const expected = await runLogin(typescript, native, scenario);
    const actual = await runLogin(native, typescript, scenario);
    if (scenario.outcome === "final-save") {
      for (const result of [actual, expected]) {
        const [guidance, cause, ...end] = result.stderr.split("\n");
        deepStrictEqual(
          guidance,
          "Sign-in completed, but GitHits could not save your credentials. Once credential storage is writable, run `githits login --force`.",
        );
        ok(
          cause?.trim(),
          "Final save failure should explain the storage error",
        );
        deepStrictEqual(end, ["", ""]);
        result.stderr = `${guidance}\n<platform error>\n\n`;
      }
    }
    if (scenario.outcome === "bind") {
      deepStrictEqual(actual.requests, [
        "GET /.well-known/oauth-authorization-server",
      ]);
      deepStrictEqual(actual.stdout, "");
      ok(expected.stderr.startsWith("Failed to start callback server:"));
      deepStrictEqual(expected.requests, [
        ...actual.requests,
        "POST /register",
      ]);
      continue;
    }
    if (scenario.outcome === "storage") {
      const detail = "Could not save your GitHits sign-in:";
      ok(expected.stderr.startsWith(detail));
      ok(actual.stderr.startsWith(detail));
      const normalizePlatformError = (value: string) =>
        value.replace(/^[^\n]+/, `${detail} <platform error>`);
      actual.stderr = normalizePlatformError(actual.stderr);
      expected.stderr = normalizePlatformError(expected.stderr);
    }
    if (scenario.outcome === "browser-failure") {
      for (const result of [actual, expected]) {
        // On Linux Node launches its bundled helper successfully, even when
        // the helper cannot open a browser. Native spawns xdg-open directly.
        const warning = /^Could not open browser automatically: .+\n\n/m;
        deepStrictEqual(
          warning.test(result.stdout),
          result === actual || process.platform !== "linux",
        );
        ok(
          result.stdout.includes(
            "If the browser did not open, open this URL:\n\n  <sign-in URL>",
          ),
        );
        result.stdout = result.stdout.replace(warning, "");
      }
    }
    ok(
      actual.page === expected.page,
      `Callback HTML differs for ${scenario.name}`,
    );
    actual.page = null;
    expected.page = null;
    deepStrictEqual(
      actual,
      expected,
      `Native login differs for ${scenario.name}`,
    );
  }
  console.log(
    "Browser login and callback pages match TypeScript with isolated fake OAuth",
  );
}

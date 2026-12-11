import { expect, test } from "bun:test";
import { ok } from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { defaultCodeDiffResult } from "../src/services/test-helpers.js";
import { createIsolatedSmokeEnvironment } from "./smoke-environment.ts";
import {
  appendCliArgs,
  SOURCE_CLI_LAUNCH_TARGET,
} from "./smoke-launch-target.ts";

const discovery = "/.well-known/oauth-authorization-server";
const emptyResult = {
  hits: [],
  targets: [],
  unavailableTargets: [],
  indexingEstimates: [],
  targetResolutions: [],
  pathWarnings: [],
  traversal: "COMPLETE",
  nextCursor: null,
  totalMatches: 0,
};

test
  .skipIf(process.platform === "win32")
  .each(["grep text", "grep json", "grep cancel", "code diff"])(
  "TypeScript automatic sign-in in a PTY (%s)",
  async (mode) => {
    const isolated = createIsolatedSmokeEnvironment("githits-auto-sign-in-", {
      PATH: process.env.PATH,
    });
    const requests: string[] = [];
    const fixture = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request) {
        const url = new URL(request.url);
        requests.push(`${request.method} ${url.pathname}`);
        switch (url.pathname) {
          case discovery:
            return Response.json({
              authorization_endpoint: new URL("/authorize", url),
              registration_endpoint: new URL("/register", url),
              token_endpoint: new URL("/token", url),
            });
          case "/register":
            return Response.json({
              client_id: "fixture-client",
              client_secret: "fixture-secret",
            });
          case "/token": {
            const form = new URLSearchParams(await request.text());
            expect(form.get("code")).toBe("fixture-code");
            return Response.json({
              access_token: "fixture-cli-access",
              refresh_token: "fixture-cli-refresh",
              expires_in: 3600,
            });
          }
          case "/api/graphql": {
            expect(request.headers.get("authorization")).toBe(
              "Bearer fixture-cli-access",
            );
            const body = (await request.json()) as {
              query: string;
              variables: { pattern: string };
            };
            if (mode === "code diff") {
              expect(body.query).toContain("codeDiff(");
              return Response.json({
                data: { codeDiff: defaultCodeDiffResult },
              });
            }
            expect(body.variables.pattern).toBe("router");
            return Response.json({ data: { grep: emptyResult } });
          }
          default:
            return new Response(null, { status: 404 });
        }
      },
    });
    const stderrPath = join(isolated.root, "stderr");
    // Intercept the system launchers and the bundled Linux xdg-open's BROWSER.
    for (const browser of ["open", "xdg-open"]) {
      writeFileSync(join(isolated.root, browser), "#!/bin/sh\nexit 0\n", {
        mode: 0o700,
      });
    }
    const args =
      mode === "code diff"
        ? [
            "code",
            "diff",
            "npm:express",
            "4.18.1..4.18.2",
            "--name-only",
            "--json",
          ]
        : [
            "grep",
            "router",
            "npm:express",
            ...(mode === "grep text" ? [] : ["--json"]),
          ];
    const timeout = AbortSignal.timeout(8_000);
    const decoder = new TextDecoder();
    let stdout = "";
    const child = Bun.spawn(
      [
        "/bin/sh",
        "-c",
        'log=$1; shift; exec "$@" 2>"$log"',
        "sign-in-smoke",
        stderrPath,
        ...appendCliArgs(SOURCE_CLI_LAUNCH_TARGET, args),
      ],
      {
        cwd: isolated.root,
        env: {
          ...isolated.env,
          PATH: `${isolated.root}:${isolated.env.PATH}`,
          BROWSER: join(isolated.root, "open"),
          TERM: "xterm",
          NO_COLOR: "1",
          GITHITS_MCP_URL: fixture.url.origin,
          GITHITS_CODE_NAV_URL: fixture.url.origin,
        },
        terminal: {
          cols: 60,
          data(_terminal, bytes) {
            stdout += decoder.decode(bytes, { stream: true });
          },
        },
        signal: timeout,
      },
    );
    try {
      // Stdin and stdout use the PTY, with stderr captured independently.
      const browserLink =
        /^ {2}(http:\/\/127\.0\.0\.1:\d+\/authorize\?[^\r\n]+)\r?\n/m;
      let link: string | undefined;
      while (!link && child.exitCode === null && !timeout.aborted) {
        if (existsSync(stderrPath))
          link = browserLink.exec(readFileSync(stderrPath, "utf8"))?.[1];
        if (!link) await Bun.sleep(10);
      }
      ok(link, "the CLI should offer the sign-in URL on stderr");
      const signIn = new URL(link);
      expect(signIn.origin).toBe(fixture.url.origin);
      const callback = new URL(signIn.searchParams.get("redirect_uri") ?? "");
      expect(callback.hostname).toBe("127.0.0.1");
      if (mode === "grep cancel") {
        callback.searchParams.set("error", "access_denied");
      } else {
        callback.searchParams.set(
          "state",
          signIn.searchParams.get("state") ?? "",
        );
        callback.searchParams.set("code", "fixture-code");
      }
      const response = await fetch(callback, {
        signal: timeout,
        redirect: "error",
      });
      expect(response.status).toBe(200);
      await response.text();

      expect(await child.exited).toBe(mode === "grep cancel" ? 1 : 0);
      const output = (stdout + decoder.decode()).trim();
      const diagnostics = readFileSync(stderrPath, "utf8");
      expect(requests).toEqual([
        `GET ${discovery}`,
        "POST /register",
        ...(mode === "grep cancel" ? [] : ["POST /token", "POST /api/graphql"]),
      ]);
      if (mode === "grep cancel") {
        expect(output).toBe("");
        expect(
          JSON.parse(diagnostics.trim().split("\n").at(-1) ?? "{}"),
        ).toMatchObject({
          code: "AUTH_REQUIRED",
          retryable: false,
        });
      } else {
        expect(diagnostics).toContain(
          "Authentication complete. Running command...",
        );
        if (mode === "code diff") {
          expect(JSON.parse(output)).toMatchObject({
            view: "name-only",
            files: [{ path: "lib/express.js" }],
          });
        } else if (mode === "grep json") {
          expect(JSON.parse(output)).toMatchObject({
            hits: [],
            totalMatches: 0,
          });
        } else {
          expect(output).toBe("No matches found.");
        }
      }
    } finally {
      if (child.exitCode === null) child.kill();
      await child.exited;
      child.terminal?.close();
      fixture.stop(true);
      isolated.cleanup();
    }
  },
  10_000,
);

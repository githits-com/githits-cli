// Run on Windows or from a detached shell so the parent and marker cases do
// not inherit a POSIX controlling terminal.
import { deepStrictEqual, ok } from "node:assert";
import { createHash } from "node:crypto";
import { withMcpClient } from "./mcp-call.ts";
import { createIsolatedSmokeEnvironment } from "./smoke-environment.ts";
import {
  appendCliArgs,
  type CliLaunchTarget,
  parseCliLaunchTarget,
  SOURCE_CLI_LAUNCH_TARGET,
} from "./smoke-launch-target.ts";

const { target: native, remainingArgs } = parseCliLaunchTarget(
  process.argv.slice(2),
);
ok(
  native.kind === "native" && remainingArgs.length === 0,
  "Expected --cli-bin <native release binary>",
);

const isolated = createIsolatedSmokeEnvironment("githits-session-smoke-", {
  PATH: process.env.PATH,
  SystemRoot: process.env.SystemRoot,
  WINDIR: process.env.WINDIR,
  TEMP: process.env.TEMP,
  TMP: process.env.TMP,
});

let requests: Array<{ name: string | null; session: string | null }> = [];
const api = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch(request) {
    requests.push({
      name: request.headers.get("x-githits-client-name"),
      session: request.headers.get("x-githits-session-id"),
    });
    return new Response(null, { status: 401 });
  },
});
const env = {
  ...isolated.env,
  GITHITS_API_URL: api.url.origin,
  GITHITS_PUBLIC_API_URL: api.url.origin,
  GITHITS_MCP_URL: api.url.origin,
  GITHITS_CODE_NAV_URL: api.url.origin,
  GITHITS_API_TOKEN: "synthetic-session-smoke-token",
  npm_lifecycle_event: "npx",
  NO_COLOR: "1",
};

const hash = (value: string): string =>
  createHash("sha256").update(value).digest("hex").slice(0, 16);

async function runCli(
  target: CliLaunchTarget,
  markers: Record<string, string>,
): Promise<{ code: string; stderr: string }> {
  const child = Bun.spawn(
    appendCliArgs(target, ["pkg", "info", "npm:express", "--json"]),
    {
      env: { ...env, ...markers },
      stdout: "ignore",
      stderr: "pipe",
      signal: AbortSignal.timeout(8_000),
    },
  );
  const [status, stderr] = await Promise.all([
    child.exited,
    new Response(child.stderr).text(),
  ]);
  ok(status === 1, `${target.kind} CLI must exit with the fixture error`);
  const result: { code: string } = JSON.parse(stderr);
  return { code: result.code, stderr };
}

try {
  const terminal = "windows-terminal-fixture";
  const override = "explicit_fixture-1";
  const cases: Array<[string, Record<string, string>, string]> = [
    ["parent fallback", {}, hash(String(process.pid))],
    [
      "Windows Terminal marker",
      { WT_SESSION: terminal, VSCODE_PID: "editor-window" },
      hash(terminal),
    ],
    [
      "Codex thread",
      { WT_SESSION: terminal, CODEX_THREAD_ID: "codex-thread-fixture" },
      hash("codex:codex-thread-fixture"),
    ],
    [
      "explicit override",
      {
        WT_SESSION: terminal,
        CODEX_THREAD_ID: "codex-thread-fixture",
        GITHITS_SESSION_ID: override,
      },
      override,
    ],
  ];
  for (const target of [SOURCE_CLI_LAUNCH_TARGET, native]) {
    for (const [label, markers, session] of cases) {
      requests = [];
      const { code } = await runCli(target, markers);
      ok(
        code === "AUTH_REQUIRED",
        `${target.kind} CLI ${label} must reach the loopback fixture`,
      );
      deepStrictEqual(
        requests,
        [{ name: "githits-cli", session }],
        `${target.kind} CLI ${label}`,
      );
    }

    requests = [];
    const invalid = "invalid/raw-fixture";
    const { code, stderr } = await runCli(target, {
      GITHITS_SESSION_ID: invalid,
    });
    ok(
      code === "INVALID_ARGUMENT" && !stderr.includes(invalid),
      `${target.kind} CLI must report a redacted invalid override`,
    );
    deepStrictEqual(requests, [], "Invalid overrides must make no API request");

    await withMcpClient(
      target,
      { env: { ...env, WT_SESSION: terminal } },
      (client) =>
        client.callTool({
          name: "pkg_info",
          arguments: { target: "npm:express" },
        }),
    );
    deepStrictEqual(
      requests,
      [{ name: "githits-cli/mcp", session: hash(terminal) }],
      `${target.kind} stdio server Windows Terminal marker`,
    );
  }
  console.log("Session attribution CLI and MCP wire checks passed");
} finally {
  await api.stop(true);
  isolated.cleanup();
}

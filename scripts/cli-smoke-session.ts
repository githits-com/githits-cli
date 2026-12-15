// Run `bun run build` first so dist/cli.js reflects the current sources.
// --posix runs the controlling-terminal cases. The default cases need
// Windows or a detached shell without an inherited POSIX terminal.
import { deepStrictEqual, ok } from "node:assert";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { shellQuote } from "../packages/mcp/src/shared/shell-quote.ts";
import { withMcpClient } from "./mcp-call.ts";
import { withCleanup } from "./smoke-cleanup.ts";
import { createIsolatedSmokeEnvironment } from "./smoke-environment.ts";
import {
  appendCliArgs,
  type CliLaunchTarget,
  forwardedCliEntryArgs,
  parseCliLaunchTarget,
} from "./smoke-launch-target.ts";

const { target: native, remainingArgs } = parseCliLaunchTarget(
  process.argv.slice(2),
);
const npm = remainingArgs[0] === "--npm";
if (npm) remainingArgs.shift();
const posix = remainingArgs.length === 1 && remainingArgs[0] === "--posix";
ok(
  native.kind === "native" && (remainingArgs.length === 0 || posix),
  "Expected --cli-bin <native release binary> [--posix]",
);

// Both CI jobs build the CLI for setup smoke first. Exercise the shipped
// Node entry point without loading the source module graph in every child.
const targets = npm
  ? [native]
  : [
      parseCliLaunchTarget([
        "--cli-entry",
        fileURLToPath(new URL("../dist/cli.js", import.meta.url)),
      ]).target,
      native,
    ];

const registry = process.env.npm_config_registry;
const proxy = process.env.HTTPS_PROXY;
if (npm) {
  const local = /^http:\/\/127\.0\.0\.1:\d+$/;
  ok(
    registry && local.test(registry) && proxy && local.test(proxy),
    "The npm rehearsal requires a loopback registry and proxy",
  );
}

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
// Only the npm cache comes from the parent rehearsal. Observe
// the parent at the JS entry itself so npm's own wrapper processes count.
const caller = join(isolated.root, "caller");
const observer = join(isolated.root, "observe.cjs");
const env = {
  ...isolated.env,
  ...(npm
    ? {
        // Only the rehearsal's physical cache and seeded update record are shared.
        npm_config_registry: registry as string,
        npm_config_cache: join(process.cwd(), "cache"),
        npm_config_prefix: join(isolated.root, "prefix"),
        npm_config_userconfig: join(isolated.root, "user.npmrc"),
        npm_config_globalconfig: join(isolated.root, "global.npmrc"),
        npm_config_audit: "false",
        npm_config_fund: "false",
        npm_config_update_notifier: "false",
        npm_config_fetch_retries: "0",
        HTTP_PROXY: proxy as string,
        HTTPS_PROXY: proxy as string,
        NO_PROXY: "localhost,127.0.0.1",
        XDG_CONFIG_HOME: process.cwd(),
        APPDATA: process.cwd(),
        NODE_OPTIONS: `--require "${observer.replaceAll("\\", "/")}"`,
      }
    : { npm_lifecycle_event: "npx" }),
  GITHITS_API_URL: api.url.origin,
  GITHITS_PUBLIC_API_URL: api.url.origin,
  GITHITS_MCP_URL: api.url.origin,
  GITHITS_CODE_NAV_URL: api.url.origin,
  GITHITS_API_TOKEN: "synthetic-session-smoke-token",
  NO_COLOR: "1",
};

const cliArgs = ["pkg", "info", "npm:express", "--json"];
const CLI_PROBE_TIMEOUT_MS = 15_000;
const hash = (value: string): string =>
  createHash("sha256").update(value).digest("hex").slice(0, 16);

async function runCli(
  target: CliLaunchTarget,
  label: string,
  markers: Record<string, string>,
): Promise<{ code: string; stderr: string }> {
  const signal = AbortSignal.timeout(CLI_PROBE_TIMEOUT_MS);
  const child = Bun.spawn(appendCliArgs(target, cliArgs), {
    env: { ...env, ...markers },
    stdout: "ignore",
    stderr: "pipe",
    signal,
  });
  const [status, stderr] = await Promise.all([
    child.exited,
    new Response(child.stderr).text(),
  ]);
  const outcome = signal.aborted
    ? `timed out after ${CLI_PROBE_TIMEOUT_MS} ms`
    : `exited with status ${status}`;
  ok(
    status === 1,
    `${target.kind} CLI ${label} ${outcome}; expected fixture exit 1, loopback requests: ${requests.length}`,
  );
  const result: { code: string } = JSON.parse(stderr);
  return { code: result.code, stderr };
}

async function checkParentAndMarkers(): Promise<void> {
  const terminal = "windows-terminal-fixture";
  const override = "explicit_fixture-1";
  const cases: Array<[string, Record<string, string>, string]> = [
    ["parent fallback", {}, hash(String(process.pid))],
    [
      "Claude",
      { CLAUDE_CODE_SESSION_ID: "claude-marker" },
      hash("claude-marker"),
    ],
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
  for (const target of targets) {
    for (const [label, markers, session] of cases) {
      requests = [];
      const { code } = await runCli(target, label, markers);
      const expected = () =>
        npm && label === "parent fallback"
          ? hash(readFileSync(caller, "utf8"))
          : session;
      ok(
        code === "AUTH_REQUIRED",
        `${target.kind} CLI ${label} must reach the loopback fixture`,
      );
      deepStrictEqual(
        requests,
        [{ name: "githits-cli", session: expected() }],
        `${target.kind} CLI ${label}`,
      );
      if (npm || label === "Windows Terminal marker") {
        requests = [];
        await withMcpClient(target, { env: { ...env, ...markers } }, (client) =>
          client.callTool({
            name: "pkg_info",
            arguments: { target: "npm:express" },
          }),
        );
        deepStrictEqual(
          requests,
          [{ name: "githits-cli/mcp", session: expected() }],
          `${target.kind} stdio server ${label}`,
        );
      }
    }

    requests = [];
    const invalid = "invalid/raw-fixture";
    const { code, stderr } = await runCli(target, "invalid override", {
      GITHITS_SESSION_ID: invalid,
    });
    ok(
      code === "INVALID_ARGUMENT" && !stderr.includes(invalid),
      `${target.kind} CLI must report a redacted invalid override`,
    );
    deepStrictEqual(requests, [], "Invalid overrides must make no API request");
  }
}

async function checkPosixTerminals(): Promise<void> {
  const commands = targets.map((target) => appendCliArgs(target, cliArgs));
  const mcpCall = fileURLToPath(new URL("./mcp-call.ts", import.meta.url));
  const mcp = targets.map((target) => [
    process.execPath,
    mcpCall,
    ...forwardedCliEntryArgs(target),
    "pkg_info",
    JSON.stringify({ target: "npm:express" }),
  ]);

  async function terminalSession(override?: string): Promise<string> {
    requests = [];
    const invocation = [...commands, ...commands, ...mcp].map((args) => {
      // Each request gets a fresh shell parent inside the same terminal.
      const call = args.map(shellQuote).join(" ");
      const script = `${call} </dev/null >/dev/null 2>&1; test "$?" -eq 1`;
      return `/bin/sh -c ${shellQuote(script)}`;
    });
    const child = Bun.spawn(["/bin/sh", "-ec", invocation.join("\n")], {
      env: {
        ...env,
        VSCODE_PID: "shared-editor-fixture",
        ...(override ? { GITHITS_SESSION_ID: override } : {}),
      },
      terminal: { data() {} },
      signal: AbortSignal.timeout(30_000),
    });
    try {
      ok((await child.exited) === 0, "CLI and MCP must reach the PTY fixture");
    } finally {
      child.terminal?.close();
    }

    deepStrictEqual(
      requests.map(({ name }) => name),
      [...commands, ...commands]
        .map(() => "githits-cli")
        .concat(mcp.map(() => "githits-cli/mcp")),
    );
    const session = requests[0]?.session;
    ok(
      session &&
        (override ? session === override : /^[0-9a-f]{16}$/.test(session)),
      "Expected the explicit or hashed session ID",
    );
    ok(
      requests.every((request) => request.session === session),
      "TypeScript and Rust CLI and MCP requests in one PTY must agree",
    );
    return session;
  }

  const first = await terminalSession();
  ok(
    (await terminalSession()) !== first,
    "Separate PTYs with the same editor marker must have distinct sessions",
  );
  await terminalSession("posix-explicit-override");
}

await withCleanup(checkSession, async () => {
  await api.stop(true);
  isolated.cleanup();
});

async function checkSession(): Promise<void> {
  if (npm) {
    // npm 10 scans this isolated global library before resolving npx.
    const prefix = join(isolated.root, "prefix");
    mkdirSync(process.platform === "win32" ? prefix : join(prefix, "lib"), {
      recursive: true,
    });
    writeFileSync(
      observer,
      `
  const fs = require("node:fs");
  if (process.argv[1] && require("node:path").basename(fs.realpathSync(process.argv[1]))==="cli.js")
    fs.writeFileSync(${JSON.stringify(caller)},String(process.ppid));
`,
    );
  }
  if (posix) await checkPosixTerminals();
  else await checkParentAndMarkers();
  console.log("Session attribution CLI and MCP wire checks passed");
}

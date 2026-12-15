import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readdir,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { withMcpClient } from "../mcp-call.ts";
import { withCleanup } from "../smoke-cleanup.ts";
import { digest, type Target } from "./collect.ts";
import { createInstall, type Install } from "./launch.ts";
import { startRegistry } from "./registry.ts";

async function seed(
  install: Install,
  version: string,
  deprecatedReason?: string,
): Promise<void> {
  const dir = join(install.cwd, "githits");
  await mkdir(dir, { recursive: true });
  const checkedAt = new Date().toISOString();
  await writeFile(
    join(dir, "update-check.json"),
    JSON.stringify({
      checkedAt,
      latestVersion: version,
      currentVersionStatus: { checkedAt, version, deprecatedReason },
    }),
  );
}

async function modules(install: Install, kind: string): Promise<string> {
  if (kind === "global")
    return join(
      install.cwd,
      "prefix",
      process.platform === "win32" ? "" : "lib",
      "node_modules",
    );
  const cache = join(install.cwd, "cache", "_npx");
  const keys = await readdir(cache);
  assert.equal(keys.length, 1);
  assert(keys[0]);
  return join(cache, keys[0], "node_modules");
}

export async function verify(
  dir: string,
  target: Target,
  commit: string,
  nodeVersion: string,
): Promise<void> {
  assert.deepEqual(
    JSON.parse(
      execFileSync(
        "node",
        [
          "-p",
          "JSON.stringify([process.platform,process.arch,process.versions.node])",
        ],
        { encoding: "utf8" },
      ),
    ),
    [target.os, target.cpu, nodeVersion],
  );
  assert.equal(target.os, process.platform);

  const manifest = await Bun.file(join(dir, "manifest.json")).json();
  assert.equal(manifest.commit, commit);
  const { candidate, control, rollback } = manifest.release;
  const binaryHash = manifest.builds.find(
    (b: { target: string }) => b.target === target.triple,
  ).sha256;
  const registry = await startRegistry(dir);
  const home = await mkdtemp(join(tmpdir(), "npm-rehearsal-"));
  const requests: Headers[] = [];
  let cancel: { entered: () => void; release: Promise<void> } | undefined;
  const api = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      if (cancel) {
        cancel.entered();
        await cancel.release;
        return new Response(null, { status: 401 });
      }
      requests.push(req.headers);
      return new Response(null, { status: 401 });
    },
  });
  let external = 0;
  const deny = createServer((socket) => {
    external++;
    socket.destroy();
  });
  await new Promise<void>((done) => deny.listen(0, "127.0.0.1", done));
  const address = deny.address();
  assert(address && typeof address !== "string");
  const proxy = `http://127.0.0.1:${address.port}`;
  const env = {
    HTTPS_PROXY: proxy,
    HTTP_PROXY: proxy,
    NO_PROXY: "localhost,127.0.0.1",
    GITHITS_CODE_NAV_URL: api.url.origin,
    GITHITS_PUBLIC_API_URL: api.url.origin,
    GITHITS_API_URL: api.url.origin,
    GITHITS_MCP_URL: api.url.origin,
    GITHITS_API_TOKEN: "synthetic-session-smoke-token",
    GITHITS_AGENT: "rehearsal/1",
    CODEX_THREAD_ID: "npm-fixture",
  };
  const args = ["pkg", "info", "npm:express", "--json"];
  async function probe(install: Install, version: string): Promise<void> {
    const cli = await install.run(args);
    assert.equal(cli.code, 1, cli.stderr);
    assert.equal(JSON.parse(cli.stderr).code, "AUTH_REQUIRED");
    const started = performance.now();
    await withMcpClient(
      { kind: "native", argv: install.command },
      { cwd: install.cwd, env: install.env as Record<string, string> },
      async (client) => {
        console.log(
          JSON.stringify({
            version,
            initializeMs: performance.now() - started,
          }),
        );
        assert.equal(client.getServerVersion()?.version, version);
        await client.callTool({
          name: "pkg_info",
          arguments: { target: "npm:express" },
        });
      },
    );
    assert.deepEqual(
      requests
        .splice(0)
        .map((h) =>
          ["client-name", "client-version", "agent", "session-id"].map((k) =>
            h.get(`x-githits-${k}`),
          ),
        ),
      ["githits-cli", "githits-cli/mcp"].map((name, i) => [
        name,
        version,
        i ? "githits-mcp-parity-smoke/0.1.0" : env.GITHITS_AGENT,
        createHash("sha256")
          .update("codex:npm-fixture")
          .digest("hex")
          .slice(0, 16),
      ]),
    );
  }
  await withCleanup(exercise, async () => {
    registry.stop();
    api.stop(true);
    deny.close();
    await rm(home, { recursive: true, force: true });
  });

  async function exercise(): Promise<void> {
    if (
      target.os === "win32" &&
      target.cpu === "x64" &&
      nodeVersion === "20.18.1"
    ) {
      for (let round = 0; round < 50; round++) {
        for (const version of round % 2
          ? [control, candidate]
          : [candidate, control]) {
          registry.setLatest(version);
          const directory = join(home, "pair-" + round + "-" + version);
          const pair = await createInstall(directory, registry.origin, "npx");
          Object.assign(pair.env, env);
          const started = performance.now();
          const outcomes = await Promise.all([
            pair.run(["--version"]),
            pair.run(["--version"]),
          ]);
          const expected =
            version === candidate ? "githits " + version : version;
          console.log(
            JSON.stringify({
              comparison: round,
              version,
              ms: Math.round(performance.now() - started),
              results: outcomes.map(({ code, stdout, stderr }) => ({
                code,
                ok: code === 0 && stdout.trim() === expected,
                tar: stderr.includes("TAR_ENTRY_ERROR"),
                eperm: stderr.includes("EPERM"),
                enoent: stderr.includes("ENOENT"),
                missing:
                  stderr.includes("not recognized") ||
                  stderr.includes("MODULE_NOT_FOUND"),
                unlink: stderr.includes("unlink"),
                index: stderr.includes("index.js.DELETE"),
                busy: stderr.includes("EBUSY"),
                length: stderr.length,
              })),
            }),
          );
        }
      }
    }
    for (const kind of ["global", "npx"] as const) {
      for (const [label, sequence] of [
        ["fresh", [candidate]],
        ["upgrade", [control, candidate, rollback]],
      ] as const) {
        let controlStatuses: Record<string, number> | undefined;
        const install = await createInstall(
          join(home, kind + label),
          registry.origin,
          kind,
        );
        Object.assign(install.env, env);
        for (const version of sequence) {
          registry.setLatest(version);
          registry.downloads.length = 0;
          await seed(install, version);
          if (kind === "global") await install.install();
          const result = await install.run(["--version"]);
          assert.equal(result.code, 0, result.stderr);
          const native = version === candidate;
          assert.equal(
            result.stdout.trim(),
            native ? `githits ${version}` : version,
          );
          const base = await modules(install, kind);
          assert.equal(
            (await Bun.file(join(base, "githits", "package.json")).json())
              .version,
            version,
          );
          const bin = join(
            kind === "global" ? join(base, "githits", "node_modules") : base,
            target.name,
            target.executable,
          );
          if (native) {
            assert.equal(await digest(bin), binaryHash);
            if (label === "fresh")
              assert.deepEqual(
                registry.downloads.sort(),
                [`${target.name}@${version}`, `githits@${version}`].sort(),
              );
          } else assert(!(await Bun.file(bin).exists()));
          await probe(install, version);
          if (native && label === "fresh" && kind === "global") {
            const direct = {
              ...install,
              command: [bin] as [string],
              run: (argv: string[]) => install.invoke([bin, ...argv]),
            };
            await probe(direct, version);
            if (process.platform === "win32") {
              const ps = await install.invoke([
                "powershell.exe",
                "-NoProfile",
                "-ExecutionPolicy",
                "Bypass",
                "-File",
                join(install.cwd, "prefix/githits.ps1"),
                "--version",
              ]);
              assert.equal(ps.code, 0, ps.stderr);
              assert.equal(ps.stdout.trim(), result.stdout.trim());
            }
            const consumer = join(install.cwd, "consumer");
            await mkdir(consumer);
            await symlink(base, join(consumer, "node_modules"), "junction");
            const file = join(consumer, "index.mts");
            const source =
              'import {version} from "githits"; console.log(version);';
            await writeFile(file, source);
            await writeFile(join(consumer, "index.mjs"), source);
            const imported = await install.invoke([
              "node",
              join(consumer, "index.mjs"),
            ]);
            assert.equal(imported.stdout.trim(), version, imported.stderr);
            const types = await install.invoke([
              "node",
              resolve("node_modules/typescript/bin/tsc"),
              "--ignoreConfig",
              "--noEmit",
              "--module",
              "nodenext",
              "--resolveJsonModule",
              file,
            ]);
            assert.equal(types.code, 0, types.stdout + types.stderr);
          }
          if (label === "upgrade" && version !== rollback) {
            const windows = process.platform === "win32";
            const life = await install.invoke([
              windows ? "python" : "python3",
              resolve("scripts/native-npm/lifecycle.py"),
              version,
              kind,
              native ? "native" : "js",
              ...install.command,
            ]);
            assert.equal(life.code, 0, life.stderr);
            const statuses = JSON.parse(life.stdout);
            console.log(JSON.stringify({ version, kind, statuses }));
            // The JS prompt handles Ctrl-C in raw mode. Compare process signals
            // during MCP separately from that host-specific prompt status.
            // The outer npm process can finish normally on EOF before SIGTERM arrives.
            const { promptInterrupt, outer, ...processStatuses } = statuses;
            if (native) assert.deepEqual(processStatuses, controlStatuses);
            else controlStatuses = processStatuses;
            await withMcpClient(
              { kind: "native", argv: install.command },
              { cwd: install.cwd, env: install.env as Record<string, string> },
              async (client) => {
                const entered = Promise.withResolvers<void>();
                const release = Promise.withResolvers<void>();
                cancel = { entered: entered.resolve, release: release.promise };
                const abort = new AbortController();
                try {
                  const pending = client.callTool(
                    { name: "pkg_info", arguments: { target: "npm:express" } },
                    undefined,
                    { signal: abort.signal, timeout: 10000 },
                  );
                  await Promise.race([
                    entered.promise,
                    pending.then(() =>
                      assert.fail("Tool never reached the fixture"),
                    ),
                  ]);
                  abort.abort();
                  await assert.rejects(pending);
                  assert(
                    !(
                      await client.callTool(
                        { name: "quick_start", arguments: {} },
                        undefined,
                        { timeout: 10000 },
                      )
                    ).isError,
                  );
                } finally {
                  cancel = undefined;
                  release.resolve();
                }
              },
            );
            let shim = install.command[0];
            if (kind === "npx") {
              shim = join(install.cwd, windows ? "launch.cmd" : "launch");
              await writeFile(
                shim,
                windows
                  ? "@npx --yes githits@latest %*\r\n"
                  : '#!/bin/sh\nexec npx --yes githits@latest "$@"\n',
                { mode: 0o755 },
              );
            }
            const flags = [
              process.execPath,
              resolve("scripts/cli-smoke-session.ts"),
              "--cli-bin",
              shim,
              "--npm",
            ];
            for (const extra of windows ? [[]] : [[], ["--posix"]]) {
              const checked = await install.invoke([...flags, ...extra]);
              assert.equal(checked.code, 0, checked.stderr);
            }
          }
          if (native) {
            await seed(install, version, "fixture");
            const checked = await install.run(args);
            assert.equal(
              JSON.parse(checked.stderr).code,
              kind === "npx" ? "AUTH_REQUIRED" : "UPDATE_REQUIRED",
            );
            assert.equal(requests.splice(0).length, kind === "npx" ? 1 : 0);
          }
        }
      }
    }
    registry.setLatest(candidate);
    if (target.os === "linux" && target.cpu === "x64") {
      const bunx = await createInstall(
        join(home, "bunx"),
        registry.origin,
        "npx",
      );
      Object.assign(bunx.env, env, {
        BUN_INSTALL_CACHE_DIR: join(bunx.cwd, "bun-cache"),
        BUN_CONFIG_REGISTRY: registry.origin,
      });
      await seed(bunx, candidate, "fixture");
      registry.downloads.length = 0;
      const run = await bunx.invoke([
        process.execPath,
        "x",
        "githits@latest",
        ...args,
      ]);
      assert.equal(run.code, 1, run.stderr);
      assert.equal(
        JSON.parse(run.stderr.slice(run.stderr.indexOf("{"))).code,
        "AUTH_REQUIRED",
      );
      assert.equal(
        requests.splice(0)[0]?.get("x-githits-client-version"),
        candidate,
      );
      assert.deepEqual(
        registry.downloads.sort(),
        [`${target.name}@${candidate}`, `githits@${candidate}`].sort(),
      );
    }
    const concurrent = await createInstall(
      join(home, "concurrent"),
      registry.origin,
      "npx",
    );
    Object.assign(concurrent.env, env);
    for (const result of await Promise.all([
      concurrent.run(["--version"]),
      concurrent.run(["--version"]),
    ])) {
      assert.equal(result.code, 0, result.stderr);
      assert.equal(result.stdout.trim(), `githits ${candidate}`);
    }
    for (const version of [control, candidate]) {
      registry.setLatest(version);
      const timed = await createInstall(
        join(home, `timed-${version}`),
        registry.origin,
        "npx",
      );
      Object.assign(timed.env, env);
      await seed(timed, version);
      for (const cache of ["cold", "warm"]) {
        const started = performance.now();
        await withMcpClient(
          { kind: "native", argv: timed.command },
          { cwd: timed.cwd, env: timed.env as Record<string, string> },
          async (client) => {
            assert.equal(client.getServerVersion()?.version, version);
            console.log(
              JSON.stringify({
                version,
                cache,
                npxToInitializeMs: performance.now() - started,
              }),
            );
          },
        );
      }
    }
    assert.equal(external, 0, "unexpected outbound connection");
  }
}

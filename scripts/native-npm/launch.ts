import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { mkdir, realpath, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

interface Outcome {
  stdout: string;
  stderr: string;
  code: number;
}
export interface Install {
  cwd: string;
  env: NodeJS.ProcessEnv;
  command: [string, ...string[]];
  install(): Promise<void>;
  run(args: string[], extra?: NodeJS.ProcessEnv): Promise<Outcome>;
  invoke(argv: string[], extra?: NodeJS.ProcessEnv): Promise<Outcome>;
}
const windows = process.platform === "win32";
const nodeDir = dirname(
  execFileSync("node", ["-p", "process.execPath"], { encoding: "utf8" }).trim(),
);
/** A distinct prefix per install prevents npm exec from finding the global candidate. */
export async function createInstall(
  directory: string,
  registry: string,
  kind: "npx" | "global",
): Promise<Install> {
  await mkdir(directory, { recursive: true });
  // npm records broken relative package paths under aliased caches (macOS
  // /var). A second npx can then replace files the first is still executing.
  const cwd = await realpath(directory);
  const prefix = join(cwd, "prefix");
  // npm 10 checks the global library before resolving even a fresh npx install.
  await mkdir(windows ? prefix : join(prefix, "lib"), { recursive: true });
  const user = join(cwd, "user.npmrc");
  const config = join(cwd, "global.npmrc");
  await writeFile(user, "");
  await writeFile(config, "");
  const env = {
    HOME: cwd,
    USERPROFILE: cwd,
    XDG_CONFIG_HOME: cwd,
    APPDATA: cwd,
    LOCALAPPDATA: cwd,
    PATH: [nodeDir, process.env.PATH].join(windows ? ";" : ":"),
    SystemRoot: process.env.SystemRoot,
    PATHEXT: process.env.PATHEXT,
    TEMP: cwd,
    TMP: cwd,
    TMPDIR: cwd,
    npm_config_registry: registry,
    npm_config_cache: join(cwd, "cache"),
    npm_config_userconfig: user,
    npm_config_globalconfig: config,
    npm_config_prefix: prefix,
    npm_config_audit: "false",
    npm_config_fund: "false",
    npm_config_update_notifier: "false",
    npm_config_fetch_retries: "0",
    GITHITS_DISABLE_SKILL_UPDATE: "1",
    GITHITS_AUTH_STORAGE: "file",
    NO_COLOR: "1",
  };
  async function invoke(
    argv: string[],
    extra: NodeJS.ProcessEnv = {},
  ): Promise<Outcome> {
    const child = Bun.spawn(argv, {
      cwd,
      env: { ...env, ...extra },
      stdout: "pipe",
      stderr: "pipe",
      stdin: "ignore",
      signal: AbortSignal.timeout(60000),
    });
    const [code, stdout, stderr] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);
    return { code, stdout, stderr };
  }
  const command: [string, ...string[]] =
    kind === "npx"
      ? ["npx", "--yes", "githits@latest"]
      : [windows ? join(prefix, "githits.cmd") : join(prefix, "bin/githits")];
  return {
    cwd,
    env,
    command,
    invoke,
    async install() {
      assert.equal(kind, "global");
      const r = await invoke([
        "npm",
        "install",
        "--global",
        "--prefix",
        prefix,
        "githits@latest",
      ]);
      assert.equal(r.code, 0, r.stderr);
    },
    run(args, extra) {
      return invoke([...command, ...args], extra);
    },
  };
}

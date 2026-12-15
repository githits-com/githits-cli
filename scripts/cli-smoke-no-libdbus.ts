import { ok } from "node:assert";

const binary = process.argv[2];
ok(binary, "Expected the release CLI path");
const image = process.argv[3];
let reached = false;
const api = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch(request) {
    reached =
      new URL(request.url).pathname === "/v1/packages/npm/express" &&
      request.headers.get("authorization") === "Bearer synthetic-smoke-token";
    return new Response(null, { status: 401 });
  },
});
const env = {
  HOME: "/tmp",
  XDG_CONFIG_HOME: "/tmp",
  GITHITS_PUBLIC_API_URL: image
    ? `http://localhost:${api.port}`
    : api.url.origin,
  GITHITS_API_TOKEN: "synthetic-smoke-token",
  npm_lifecycle_event: "npx",
};

// Keep the fixture on the Linux runner so stock Alpine needs no glibc runtime.
const command = image
  ? [
      "docker",
      "run",
      "--rm",
      "--network",
      "host",
      "--mount",
      `type=bind,source=${binary},target=/opt/githits,readonly`,
      ...Object.keys(env).flatMap((key) => ["--env", key]),
      image,
      "/opt/githits",
    ]
  : [binary];
async function run(...args: string[]) {
  const child = Bun.spawn([...command, ...args], {
    env: image ? { ...env, PATH: process.env.PATH } : env,
    stdout: "pipe",
    stderr: "pipe",
    signal: AbortSignal.timeout(8_000),
  });
  const [exitCode, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  return { exitCode, stdout, stderr };
}

try {
  const help = await run("--help");
  ok(
    help.exitCode === 0 && help.stdout.includes("Usage:"),
    "CLI help failed without libdbus",
  );
  const version = await run("--version");
  ok(
    version.exitCode === 0 && version.stdout.startsWith("githits "),
    "CLI version failed without libdbus",
  );
  const request = await run("pkg", "info", "npm:express", "--json");
  ok(
    reached &&
      request.exitCode === 1 &&
      JSON.parse(request.stderr).code === "AUTH_REQUIRED",
    "The CLI could not reach the loopback API without libdbus",
  );
  console.log(
    "CLI help, version and environment-bearer request passed without libdbus",
  );
} finally {
  await api.stop(true);
}

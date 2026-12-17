import { strict as assert } from "node:assert";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LUNA_MODEL } from "./agent-eval-metrics.ts";
import { loadSuiteArtifact } from "./agent-eval-suite.ts";

// Exercise the production suite and Codex process. Only the Responses API is fake.
const root = mkdtempSync(join(tmpdir(), "agent-eval-canary-"));
const failure = "Canary provider refused the turn";
const requests: string[] = [];
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(request: Request): Promise<Response> {
    if (new URL(request.url).pathname !== "/v1/responses")
      return new Response(null, { status: 404 });
    requests.push(await request.text());
    return new Response(failure, { status: 400 });
  },
});

try {
  const home = join(root, "codex");
  mkdirSync(home);
  const config = join(root, "provider.toml");
  writeFileSync(
    config,
    `model = "${LUNA_MODEL}"
model_provider = "fixture"
[model_providers.fixture]
name = "fixture"
base_url = "http://127.0.0.1:${server.port}/v1"
env_key = "CANARY_FIXTURE"
wire_api = "responses"
`,
  );
  const out = join(root, "discovery");
  const suite = Bun.spawn(
    [
      "bun",
      "scripts/agent-eval-suite.ts",
      "run",
      "--suite",
      "canary",
      "--scenario",
      "discovery",
      "--codex-config",
      config,
      "--out",
      out,
    ],
    {
      env: {
        PATH: process.env.PATH,
        CODEX_HOME: home,
        CANARY_FIXTURE: "local-fixture",
      },
      stdout: "ignore",
      stderr: "inherit",
    },
  );
  assert.equal(await suite.exited, 0);
  const artifact = loadSuiteArtifact(join(out, "suite.json"));
  assert(artifact.cells.length > 0);
  assert(
    artifact.cells.every((cell) => cell.startupError?.includes(failure)),
    "Each failed cell must retain the provider error",
  );
  assert.equal(
    requests.length,
    artifact.cells.length,
    "Codex must reach the provider for both workloads",
  );
  for (const body of requests) {
    assert(
      body.includes("mcp__githits:"),
      "Codex did not advertise the GitHits MCP namespace",
    );
    assert(
      !body.includes("write_stdin"),
      "Descriptor runs must not expose shell tools",
    );
  }
  const summary = join(root, "summary.md");
  const report = Bun.spawn(
    [
      "bun",
      "scripts/agent-eval-ci-report.ts",
      "--suite",
      `discovery=${out}/suite.json`,
      "--out",
      summary,
    ],
    { stdout: "ignore", stderr: "inherit" },
  );
  assert.equal(
    await report.exited,
    1,
    "The shard must reject failed workloads",
  );
  assert(
    (await Bun.file(summary).text()).includes(failure),
    "Missing provider error in shard summary",
  );
  console.log(
    "Codex discovered GitHits and the shard reported the simulated provider failure.",
  );
} finally {
  server.stop(true);
  rmSync(root, { recursive: true, force: true });
}

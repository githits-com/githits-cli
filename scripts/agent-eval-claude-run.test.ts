import { afterEach, describe, expect, it, mock } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildAgentEvalMetricsArtifact,
  extractToolCalls,
} from "./agent-eval.ts";
import {
  type BraintrustExperimentInit,
  type BraintrustRowInput,
  type BraintrustSdk,
  type BraintrustStartSpanArgs,
  buildBraintrustExperimentInit,
  preflightAndMapClaudeRun,
  resolveBraintrustClaudeBaseline,
  runBraintrustCli,
} from "./agent-eval-braintrust.ts";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true });
});

interface RunFixtureOptions {
  sha?: string;
  prompt?: string;
  effectiveModel?: string | null;
  provider?: string;
  timeoutSeconds?: number;
  terminal?: boolean;
  dirty?: boolean;
  measurementSha?: string;
  measurementDirty?: boolean;
  dryRun?: boolean;
  cliBin?: string;
}

function claudeRun(options: RunFixtureOptions = {}): string {
  const root = mkdtempSync(join(tmpdir(), "claude-braintrust-test-"));
  roots.push(root);
  const id = "express";
  const runId = randomUUID();
  const workloadDir = join(root, "workloads", id);
  const prompt = "workloads/express/prompt.md";
  const git = {
    sha: options.sha ?? "a".repeat(40),
    branch: "eval",
    dirty: options.dirty ?? false,
  };
  const effective =
    options.effectiveModel === undefined
      ? "claude-sonnet-5-5"
      : options.effectiveModel;
  const startedAt = "2026-12-07T10:00:00.000Z";
  const observedAt = "2026-12-07T10:00:01.000Z";
  const completedAt = "2026-12-07T10:00:04.000Z";
  const agentVersion = "2.1.326 (Claude Code)";
  const events = [
    ...(effective
      ? [{ type: "system", subtype: "init", model: effective }]
      : []),
    {
      type: "assistant",
      message: {
        content: [
          {
            type: "tool_use",
            name: "Bash",
            input: {
              command:
                "githits pkg info npm:express --json --ignored fixture-secret",
            },
          },
        ],
      },
    },
    ...(options.terminal === false
      ? []
      : [
          {
            type: "result",
            usage: {
              input_tokens: 7,
              cache_read_input_tokens: 80,
              cache_creation_input_tokens: 13,
              output_tokens: 10,
            },
            total_cost_usd: 0.02,
            modelUsage: { fixtureRawProviderPayload: "fixture-secret" },
          },
        ]),
  ];
  const stdout = events.map((event) => JSON.stringify(event)).join("\n");
  const calls = extractToolCalls(
    [
      {
        line: JSON.stringify(
          events.find((event) => event.type === "assistant"),
        ),
        observedAt,
      },
    ],
    "claude",
  );
  const metrics = buildAgentEvalMetricsArtifact({
    runId,
    startedAt,
    completedAt,
    records: [
      {
        stdout,
        dryRun: options.dryRun ?? false,
        workloadId: id,
        requestedModel: "sonnet",
        agent: "claude",
        agentVersion,
        surface: "skills",
        server: "local",
        experimentalTools: false,
        targetGit: git,
        startedAt,
        completedAt,
        durationMs: 4000,
        processStatus: "success",
        finalStatus: "success",
        exitCode: 0,
        timedOut: false,
        toolCalls: calls,
        artifacts: { prompt },
      },
    ],
  });
  mkdirSync(workloadDir, { recursive: true });
  const put = (relativePath: string, value: unknown): void => {
    writeFileSync(join(root, relativePath), JSON.stringify(value));
  };
  writeFileSync(join(root, prompt), options.prompt ?? "Evaluate Express.");
  put("workloads/express/final.json", {
    status: "success",
    answer: "Normalized answer.",
    confidence: "high",
  });
  put("workloads/express/tool-calls.json", calls);
  writeFileSync(join(workloadDir, "stdout.json"), stdout);
  put("metrics.json", metrics);
  put("run.json", {
    runId,
    agent: "claude",
    claudeVersion: agentVersion,
    model: "sonnet",
    surface: "skills",
    server: "local",
    cliBin: options.cliBin,
    experimentalTools: false,
    dryRun: options.dryRun ?? false,
    intentProfile: "neutral",
    intentFragmentHash: null,
    scenario: null,
    measurementRoot: root,
    git,
    timeoutSeconds: options.timeoutSeconds ?? 60,
    workloadConcurrency: 1,
    claudeSkills: {
      provider: options.provider ?? "anthropic",
      measurementGit: {
        sha: options.measurementSha ?? "c".repeat(40),
        branch: "harness",
        dirty: options.measurementDirty ?? false,
      },
      reportingContractSha256: "d".repeat(64),
      resultSchemaSha256: "e".repeat(64),
    },
    workloads: [{ id, path: join(root, "express.md"), status: "success" }],
    env: { EXAMPLE: "fixture-secret" },
  });
  return root;
}

describe("local Claude Braintrust export", () => {
  it("rejects native binary results from the TypeScript comparison workflow", () => {
    const run = claudeRun({ cliBin: "target/release/githits" });
    expect(() => preflightAndMapClaudeRun(run)).toThrow(
      "Braintrust preflight: invalid Claude local skills run (cliBin)",
    );
  });

  it("uses normalized prompt, result, tool observations and measured Claude usage", async () => {
    const run = claudeRun();
    const [row] = preflightAndMapClaudeRun(run).rows;
    expect(row).toMatchObject({
      input: {
        workloadId: "express",
        scenario: null,
        workloadPath: "express.md",
        prompt: "Evaluate Express.",
      },
      output: { answer: "Normalized answer.", cellStatus: "success" },
      metrics: {
        raw_tool_events: 1,
        prompt_tokens: 100,
        completion_tokens: 10,
        tokens: 110,
        estimated_cost: 0.02,
      },
      metadata: {
        provider: "anthropic",
        agent: "claude",
        requestedModel: "sonnet",
        resolvedModel: "claude-sonnet-5-5",
        surface: "skills",
        codexReportFormat: null,
        toolTelemetryKnown: false,
        costKind: "claude_reported",
        toolObservations: [
          {
            tool: "pkg_info",
            surface: "cli",
            status: "started",
            startedAt: "2026-12-07T10:00:01.000Z",
            completedAt: null,
          },
        ],
      },
      toolSpans: [],
    });
    expect(row?.metrics).not.toHaveProperty("cli_tool_calls");
    expect(row?.metrics).not.toHaveProperty("completion_reasoning_tokens");
    expect(JSON.stringify(row)).not.toContain("fixture-secret");
    expect(JSON.stringify(row)).not.toContain(run);
    const result = await runBraintrustCli(
      ["--run", run, "--as-baseline", "--validate-only"],
      {
        env: {},
        print: () => {},
        publisherFactory: () => {
          throw new Error("validate-only initialized a publisher");
        },
      },
    );
    expect(result).toMatchObject({
      mode: "validate-only",
      runId: row?.metadata.runId,
      rowCount: 1,
      baseExperiment: null,
    });
    expect(JSON.stringify(result)).not.toContain("Evaluate Express");
  });

  it("keeps unavailable model, usage and outcomes unknown", () => {
    const [row] = preflightAndMapClaudeRun(
      claudeRun({ effectiveModel: null, terminal: false }),
    ).rows;
    expect(row?.metadata.model).toBeNull();
    expect(row?.metadata.costKind).toBe("unknown");
    expect(row?.metrics).toEqual({ raw_tool_events: 1, duration: 4 });
  });

  it.each([
    ["dry runs", { dryRun: true }],
    ["dirty target checkouts", { dirty: true }],
    ["dirty measurement checkouts", { measurementDirty: true }],
    ["other providers", { provider: "other" }],
  ])("rejects %s", (_label, options: RunFixtureOptions) => {
    expect(() => preflightAndMapClaudeRun(claudeRun(options))).toThrow(
      "invalid Claude local skills run",
    );
  });

  it("rejects an escaping prompt", () => {
    const root = claudeRun();
    const outside = mkdtempSync(join(tmpdir(), "claude-braintrust-outside-"));
    roots.push(outside);
    const externalPrompt = join(outside, "prompt.md");
    writeFileSync(externalPrompt, "Evaluate Express.");
    const prompt = join(root, "workloads", "express", "prompt.md");
    rmSync(prompt);
    symlinkSync(externalPrompt, prompt, "file");
    expect(() => preflightAndMapClaudeRun(root)).toThrow(
      "inconsistent Claude evidence",
    );
  });

  it("verifies the compatible baseline before initializing a local candidate", async () => {
    const baseline = claudeRun();
    const baselineMapping = preflightAndMapClaudeRun(baseline);
    const baseMetadata = buildBraintrustExperimentInit(baselineMapping, {
      project: "project",
      source: "local",
      asBaseline: true,
    }).metadata;
    const base = { name: "claude-baseline", id: "baseline-id" };
    let storedMetadata = baseMetadata;
    let storedInputs = baselineMapping.rows.map((row) => row.input);
    const match = mock(async () => ({
      objects: [{ ...base, metadata: storedMetadata }],
    }));
    const sdk: BraintrustSdk = {
      async login() {
        return { apiConn: () => ({ get_json: match }) };
      },
      initExperiment() {
        throw new Error("unexpected init");
      },
    };
    const emit = mock();
    const publication = mock((init: BraintrustExperimentInit) => ({
      startSpan(args: BraintrustStartSpanArgs) {
        emit(args);
        return {
          startSpan() {
            throw new Error("unexpected Claude child");
          },
          end() {},
        };
      },
      async name() {
        return init.experiment;
      },
      async permalink() {
        return undefined;
      },
      async flush() {},
      async fetchBaseExperiment() {
        return base;
      },
    }));
    const runtime = {
      env: { BRAINTRUST_API_KEY: "fixture-key" },
      baseResolver: async () => {
        throw new Error("unexpected Codex resolver");
      },
      claudeBaseResolver: (
        project: string,
        name: string,
        sha: string,
        inputs: BraintrustRowInput[],
      ) =>
        resolveBraintrustClaudeBaseline(
          project,
          name,
          sha,
          inputs,
          sdk,
          async () => ({
            id: Promise.resolve(base.id),
            async *fetch() {
              for (const input of storedInputs)
                yield { input, span_attributes: { type: "eval" } };
            },
          }),
        ),
      publisherFactory: publication,
      print: () => {},
    };
    for (const mismatch of [
      { prompt: "A different prompt." },
      { effectiveModel: "another-model" },
      { timeoutSeconds: 30 },
      { measurementSha: "f".repeat(40) },
    ]) {
      await expect(
        runBraintrustCli(
          ["--run", claudeRun(mismatch), "--base-experiment", base.name],
          runtime,
        ),
      ).rejects.toThrow("incompatible Claude baseline");
    }
    expect(publication).not.toHaveBeenCalled();
    const candidateSha = "b".repeat(40);
    const args = [
      "--run",
      claudeRun({ sha: candidateSha }),
      "--base-experiment",
      base.name,
    ];
    storedMetadata = { ...baseMetadata, agent: "codex" };
    await expect(runBraintrustCli(args, runtime)).rejects.toThrow(
      "incompatible Claude baseline",
    );
    storedMetadata = baseMetadata;
    storedInputs = [];
    await expect(runBraintrustCli(args, runtime)).rejects.toThrow(
      "missing persisted eval rows",
    );
    expect(publication).not.toHaveBeenCalled();
    storedInputs = baselineMapping.rows.map((row) => row.input);
    const result = await runBraintrustCli(args, runtime);
    expect(result.baseExperiment).toEqual(base);
    expect(publication.mock.calls[0]?.[0]).toMatchObject({
      baseExperimentId: base.id,
      repoInfo: { commit: candidateSha },
      metadata: {
        claudeComparison: {
          role: "candidate",
          baseline: { ...base, targetSha: "a".repeat(40) },
        },
      },
    });
    expect(emit).toHaveBeenCalledTimes(1);
    const wrongReadback = {
      ...runtime,
      publisherFactory: (init: BraintrustExperimentInit) => ({
        ...publication(init),
        async fetchBaseExperiment() {
          return null;
        },
      }),
    };
    await expect(runBraintrustCli(args, wrongReadback)).rejects.toThrow(
      "readback did not confirm",
    );
  });
});

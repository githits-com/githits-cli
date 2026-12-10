import { readFileSync, realpathSync } from "node:fs";
import { join, relative } from "node:path";
import { z } from "zod";
import {
  type AgentEvalMetrics,
  type AgentEvalRecord,
  agentEvalMetricsSchema,
} from "./agent-eval-metrics.ts";
import {
  type AgentEvalReport,
  buildRunReportFromMetadata,
  isContainedRelativePath,
  type WorkloadReport,
  workloadIdFromPath,
} from "./agent-eval-report.ts";

const sha256 = z.string().regex(/^[a-f0-9]{64}$/);
export const commitSha = z.string().regex(/^[a-f0-9]{40}$/);
const gitIdentity = z.object({
  sha: commitSha,
  branch: z.string().nullable(),
  dirty: z.boolean(),
});

const claudeRunSchema = z.object({
  runId: z.string().uuid(),
  agent: z.literal("claude"),
  claudeVersion: z.string().min(1),
  model: z.string().min(1).optional(),
  surface: z.literal("skills"),
  server: z.literal("local"),
  cliBin: z.undefined().optional(),
  dryRun: z.literal(false),
  experimentalTools: z.literal(false),
  scenario: z.null(),
  intentProfile: z.literal("neutral"),
  intentFragmentHash: z.null(),
  timeoutSeconds: z.number().positive(),
  workloadConcurrency: z.number().int().positive(),
  measurementRoot: z.string().min(1),
  git: gitIdentity.extend({ dirty: z.literal(false) }),
  claudeSkills: z.object({
    provider: z.literal("anthropic"),
    measurementGit: gitIdentity.extend({ dirty: z.literal(false) }),
    reportingContractSha256: sha256,
    resultSchemaSha256: sha256,
  }),
  workloads: z
    .array(
      z.object({
        id: z
          .string()
          .regex(/^[\w.-]+$/)
          .refine((id) => !id.includes("..") && id !== "."),
        path: z.string().min(1),
        status: z.enum(["success", "failed", "timeout"]),
      }),
    )
    .min(1),
});

interface ClaudeEvalCell {
  workloadPath: string | null;
  workload: WorkloadReport;
  record: AgentEvalRecord;
}

interface ClaudeEvalRun {
  metadata: z.infer<typeof claudeRunSchema>;
  report: AgentEvalReport;
  metrics: AgentEvalMetrics;
  cells: ClaudeEvalCell[];
}

function readContainedJson(runDir: string, name: string): unknown {
  try {
    const path = realpathSync(join(runDir, name));
    if (isContainedRelativePath(relative(runDir, path))) {
      return JSON.parse(readFileSync(path, "utf8"));
    }
  } catch {
    // Report the artifact name without raw parser output or machine paths.
  }
  throw new Error(`Braintrust preflight: missing, unsafe or invalid ${name}`);
}

/** Loads only the evidence needed to normalize a local Claude skills run. */
export function loadClaudeEvalRun(path: string): ClaudeEvalRun {
  const runDir = realpathSync(path);
  const run = claudeRunSchema.safeParse(readContainedJson(runDir, "run.json"));
  if (!run.success) {
    const fields = run.error.issues.map((issue) => issue.path.join("."));
    throw new Error(
      `Braintrust preflight: invalid Claude local skills run (${fields.join(", ")})`,
    );
  }
  const normalized = agentEvalMetricsSchema.safeParse(
    readContainedJson(runDir, "metrics.json"),
  );
  const metadata = run.data;
  if (!normalized.success || normalized.data.runId !== metadata.runId) {
    throw new Error(
      "Braintrust preflight: invalid or mismatched Claude metrics",
    );
  }
  const metrics = normalized.data;
  const report = buildRunReportFromMetadata(runDir, metadata);
  const records = new Map(
    metrics.records.map((record) => [record.workloadId, record]),
  );
  const workloadIds = new Set(
    metadata.workloads.map((workload) => workload.id),
  );
  if (
    workloadIds.size !== metadata.workloads.length ||
    metrics.records.length !== records.size ||
    records.size !== workloadIds.size
  ) {
    throw new Error(
      "Braintrust preflight: duplicate or unmatched Claude workloads",
    );
  }
  const cells = metadata.workloads.map((entry, index): ClaudeEvalCell => {
    const record = records.get(entry.id);
    const workload = report.workloads[index];
    if (
      workloadIdFromPath(entry.path) !== entry.id ||
      !record ||
      !workload ||
      workload.id !== entry.id ||
      record.agent !== metadata.agent ||
      record.usage.agent !== metadata.agent ||
      record.agentVersion !== metadata.claudeVersion ||
      record.requestedModel !== (metadata.model ?? null) ||
      record.surface !== metadata.surface ||
      record.server !== metadata.server ||
      record.scenario !== null ||
      record.guidanceProfile !== null ||
      record.reasoningEffort !== null ||
      record.intentProfile !== metadata.intentProfile ||
      record.experimentalTools ||
      record.publishedPackage !== null ||
      record.targetGit.sha !== metadata.git.sha ||
      record.targetGit.branch !== metadata.git.branch ||
      record.targetGit.dirty !== metadata.git.dirty ||
      record.processStatus !== entry.status ||
      (entry.status === "success" && !workload.finalReport) ||
      record.finalStatus !== (workload.finalReport?.status ?? null) ||
      !workload.artifacts.prompt ||
      record.artifacts.prompt !== workload.artifacts.prompt ||
      !workload.artifacts.toolCalls ||
      record.tools.logicalCallCount !== null ||
      record.tools.rawEventCount !== workload.toolCalls.rawCount ||
      record.tools.rawEventCount !== record.tools.sequence.length
    ) {
      throw new Error(
        `Braintrust preflight: inconsistent Claude evidence for ${entry.id}`,
      );
    }
    const workloadPath = relative(metadata.measurementRoot, entry.path);
    return {
      workloadPath: isContainedRelativePath(workloadPath)
        ? workloadPath.split("\\").join("/")
        : null,
      workload,
      record,
    };
  });
  return { metadata, report, metrics, cells };
}

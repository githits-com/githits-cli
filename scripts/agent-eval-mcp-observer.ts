import { spawn } from "node:child_process";
import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { z } from "zod";
import {
  killProcessTree,
  PROCESS_KILL_GRACE_MS,
} from "./agent-eval-process.ts";

const LEGACY_REVISIONS = [
  "2024-10-07",
  "2024-11-05",
  "2025-03-26",
  "2025-06-18",
  "2025-11-25",
] as const;
const MODERN_REVISION = "2026-07-28";
const VERSION_META_KEY = "io.modelcontextprotocol/protocolVersion";

const observationSchema = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("legacy"), revision: z.enum(LEGACY_REVISIONS) }),
  z.object({ mode: z.literal("modern"), revision: z.literal(MODERN_REVISION) }),
]);
export type McpProtocolObservation = z.infer<typeof observationSchema>;

const messageSchema = z.object({
  jsonrpc: z.literal("2.0"),
  id: z.union([z.string(), z.number()]),
  method: z.string().optional(),
  params: z
    .object({ _meta: z.record(z.string(), z.unknown()).optional() })
    .optional(),
  result: z.object({ protocolVersion: z.string().optional() }).optional(),
  error: z.unknown().optional(),
});

function parseLine<T>(line: string, schema: z.ZodType<T>): T | undefined {
  try {
    const parsed = schema.safeParse(JSON.parse(line));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

export function readProtocolObservations(
  text: string,
): McpProtocolObservation[] {
  const observations: McpProtocolObservation[] = [];
  for (const line of text.split("\n")) {
    const observed = parseLine(line, observationSchema);
    if (
      observed &&
      !observations.some((entry) => entry.revision === observed.revision)
    ) {
      observations.push(observed);
    }
  }
  return observations;
}

/** Match responses to opening/tool requests without retaining raw MCP frames. */
export function observeMcpProtocol(
  record: (observation: McpProtocolObservation) => void,
): { request(line: string): void; response(line: string): void } {
  const pending = new Map<number | string, McpProtocolObservation["mode"]>();
  let observed = false;
  return {
    request(line) {
      if (observed) return;
      const request = parseLine(line, messageSchema);
      if (!request) return;
      if (request.method === "initialize") {
        pending.set(request.id, "legacy");
      } else if (
        (request.method === "tools/list" || request.method === "tools/call") &&
        request.params?._meta?.[VERSION_META_KEY] === MODERN_REVISION
      ) {
        pending.set(request.id, "modern");
      }
    },
    response(line) {
      if (observed) return;
      const response = parseLine(line, messageSchema);
      if (!response || response.method !== undefined) return;
      const mode = pending.get(response.id);
      pending.delete(response.id);
      if (!mode || !response.result || response.error !== undefined) return;

      const entry = observationSchema.safeParse({
        mode,
        revision:
          mode === "modern" ? MODERN_REVISION : response.result.protocolVersion,
      });
      if (entry.success) {
        pending.clear();
        observed = true;
        record(entry.data);
      }
    },
  };
}

// Eval-only stdio relay. Forward the original bytes and record one protocol
// observation per child connection before the matching reply reaches the agent.
if (import.meta.main) {
  const [outputPath, command, ...args] = process.argv.slice(2);
  if (!outputPath || !command) {
    throw new Error("Missing MCP observer output path or command.");
  }
  const child = spawn(command, args, {
    detached: process.platform !== "win32",
    stdio: ["pipe", "pipe", "inherit"],
  });
  const observer = observeMcpProtocol((entry) => {
    appendFileSync(outputPath, `${JSON.stringify(entry)}\n`);
  });
  const requests = createInterface({ input: process.stdin });
  const responses = createInterface({ input: child.stdout });
  requests.on("line", observer.request);
  responses.on("line", observer.response);
  let forceClose: ReturnType<typeof setTimeout> | undefined;
  const stop = (signal?: "SIGINT" | "SIGTERM"): void => {
    if (signal) void killProcessTree(child, signal);
    // Agents may launch their MCP server in its own process group. EOF still
    // reaches this observer when the agent exits, even after an eval timeout.
    forceClose ??= setTimeout(() => {
      void killProcessTree(child, "SIGKILL");
    }, PROCESS_KILL_GRACE_MS);
  };
  process.stdin.once("end", () => stop());
  process.stdout.on("error", () => {
    // The peer can close its reply pipe before an in-flight tool responds.
    // Keep draining the child while its process group shuts down.
    child.stdout.unpipe(process.stdout);
    child.stdout.resume();
    stop("SIGTERM");
  });
  process.stdin.pipe(child.stdin);
  child.stdout.pipe(process.stdout, { end: false });

  child.stdin.on("error", () => {
    // The launcher reports the child's exit after a closed input pipe.
  });
  child.on("error", () => {
    console.error("Could not launch the GitHits MCP child.");
  });
  child.on("close", (code) => {
    clearTimeout(forceClose);
    requests.close();
    responses.close();
    process.stdin.unpipe(child.stdin);
    process.stdin.pause();
    process.exitCode = code ?? 1;
  });
  process.once("SIGINT", () => stop("SIGINT"));
  process.once("SIGTERM", () => stop("SIGTERM"));
}

import { describe, expect, it } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  type McpProtocolObservation,
  observeMcpProtocol,
  readProtocolObservations,
} from "./agent-eval-mcp-observer.js";

function frame(message: object): string {
  return JSON.stringify({ jsonrpc: "2.0", ...message });
}

describe("agent eval MCP protocol observation", () => {
  it("uses the successful legacy reply's revision after a modern probe", () => {
    const observed: McpProtocolObservation[] = [];
    const wire = observeMcpProtocol((entry) => observed.push(entry));
    wire.request(frame({ id: 1, method: "server/discover" }));
    wire.response(frame({ id: 1, result: { capabilities: {} } }));
    expect(observed).toEqual([]);
    wire.request(
      frame({
        id: "legacy",
        method: "initialize",
        params: { protocolVersion: "2025-11-25" },
      }),
    );
    wire.response(
      frame({ id: "legacy", result: { protocolVersion: "2025-06-18" } }),
    );
    expect(observed).toEqual([{ mode: "legacy", revision: "2025-06-18" }]);
  });

  it("requires a matching successful modern tool reply", () => {
    const observed: McpProtocolObservation[] = [];
    const wire = observeMcpProtocol((entry) => observed.push(entry));
    const params = {
      _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28" },
    };
    wire.request(frame({ id: 1, method: "tools/list", params }));
    wire.response(frame({ id: 2, result: { tools: [] } }));
    wire.response(frame({ id: 1, error: { code: -32_022 } }));
    expect(observed).toEqual([]);
    wire.request(frame({ id: 3, method: "tools/list", params }));
    wire.response(frame({ id: 3, result: { tools: [] } }));
    expect(observed).toEqual([{ mode: "modern", revision: "2026-07-28" }]);
  });

  it("reads only valid revision summaries and keeps distinct observations", () => {
    expect(
      readProtocolObservations(
        [
          '{"mode":"modern","revision":"2026-07-28"}',
          '{"mode":"legacy","revision":"2026-07-28"}',
          '{"mode":"modern","revision":"2026-07-28","extra":"ignored"}',
          '{"mode":"legacy","revision":"2025-11-25"}',
          "",
        ].join("\n"),
      ),
    ).toEqual([
      { mode: "modern", revision: "2026-07-28" },
      { mode: "legacy", revision: "2025-11-25" },
    ]);
  });

  it("forwards output and closes a stuck MCP child when the agent disconnects", async () => {
    const root = await mkdtemp(join(tmpdir(), "githits-eval-observer-"));
    const child = Bun.spawn(
      [
        process.execPath,
        "run",
        fileURLToPath(new URL("./agent-eval-mcp-observer.ts", import.meta.url)),
        join(root, "protocol.jsonl"),
        process.execPath,
        "-e",
        'console.log("fixture-ready"); setInterval(() => {}, 1_000);',
      ],
      { stdin: "pipe", stdout: "pipe", stderr: "ignore" },
    );
    const reader = child.stdout.getReader();
    try {
      expect(new TextDecoder().decode((await reader.read()).value)).toBe(
        "fixture-ready\n",
      );
      await child.stdin.end();
      expect(await child.exited).toBe(1);
    } finally {
      reader.releaseLock();
      child.kill();
      await rm(root, { force: true, recursive: true });
    }
  });
});

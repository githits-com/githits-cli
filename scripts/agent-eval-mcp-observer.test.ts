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

  it.each([{ closeReplyPipe: false }, { closeReplyPipe: true }])(
    "closes a stuck MCP child after disconnect %j",
    async ({ closeReplyPipe }) => {
      const root = await mkdtemp(join(tmpdir(), "githits-eval-observer-"));
      const child = Bun.spawn(
        [
          process.execPath,
          "run",
          fileURLToPath(
            new URL("./agent-eval-mcp-observer.ts", import.meta.url),
          ),
          join(root, "protocol.jsonl"),
          process.execPath,
          "-e",
          [
            'process.on("SIGTERM", () => {});',
            'process.stdin.once("end", () => console.log("fixture-late"));',
            "process.stdin.resume();",
            'console.log("fixture-ready:" + process.pid);',
            "setInterval(() => {}, 1_000);",
          ].join(" "),
        ],
        { stdin: "pipe", stdout: "pipe", stderr: "pipe" },
      );
      const reader = child.stdout.getReader();
      async function readLine(): Promise<string> {
        const decoder = new TextDecoder();
        let line = "";
        while (!line.endsWith("\n")) {
          const { value, done } = await reader.read();
          if (done) break;
          line += decoder.decode(value);
        }
        return line;
      }
      let fixturePid: number | undefined;
      let deadline: ReturnType<typeof setTimeout> | undefined;
      try {
        const ready = await readLine();
        expect(ready).toMatch(/^fixture-ready:\d+\n$/);
        fixturePid = Number(ready.split(":")[1]);
        if (closeReplyPipe) await reader.cancel();
        // Allow both Bun processes to start before measuring disconnect. The
        // observer deliberately waits two seconds before forcing a stuck child out.
        const timeout = new Promise<never>((_, reject) => {
          deadline = setTimeout(
            () =>
              reject(new Error("Observer did not shut down within 5s of EOF")),
            5_000,
          );
        });
        const [code, stderr, reply] = await Promise.race([
          Promise.all([
            child.exited,
            new Response(child.stderr).text(),
            readLine(),
            child.stdin.end(),
          ]),
          timeout,
        ]);
        expect(code).toBe(1);
        expect(stderr).toBe("");
        expect(reply).toBe(closeReplyPipe ? "" : "fixture-late\n");
        const pid = fixturePid;
        expect(() => process.kill(pid, 0)).toThrow();
      } finally {
        clearTimeout(deadline);
        reader.releaseLock();
        child.kill();
        if (fixturePid) {
          try {
            process.kill(fixturePid, "SIGKILL");
          } catch {
            // The expected outcome is that the observer has already stopped it.
          }
        }
        await rm(root, { force: true, recursive: true });
      }
    },
    15_000,
  );
});

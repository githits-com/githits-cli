import { expect, it, mock } from "bun:test";
import type { AgenticAskRequest } from "@githits/core-internal";
import {
  AgenticAskInterruptedError,
  FetchTimeoutError,
} from "@githits/core-internal/browser";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createDescriptorServices, createMcpServer } from "../mcp/server.js";
import { createGetExampleTool } from "./get-example.js";
import { createResearchTool } from "./research.js";

const blanks = [
  "",
  " ",
  "\t\r\n",
  "\u0085",
  "\u2003\u3000",
  "\uFEFF",
  " \uFEFF\u0085",
];
const thread = "018f47a6-7b32-7b1e-8f45-6a2d39c81720";

it("rejects blank paid arguments before direct calls or progress", async () => {
  const search = mock(async () => "example");
  const ask = mock(async (_request: AgenticAskRequest) => ({
    display_markdown: "answer",
  }));
  const begin = mock(async () => undefined);
  const example = createGetExampleTool({ search });
  const research = createResearchTool({ ask });
  const context = { progress: { begin } };
  for (const blank of blanks) {
    for (const result of [
      await example.handler({ query: blank, format: "json" }, context),
      await example.handler(
        { query: "ok", language: blank, format: "json" },
        context,
      ),
      await research.handler({ question: blank, format: "json" }, context),
      await research.handler(
        { question: "ok", target: blank, format: "json" },
        context,
      ),
      await research.handler(
        { question: "ok", thread_id: blank, format: "json" },
        context,
      ),
    ]) {
      expect(result.isError).toBe(true);
      expect(JSON.parse(result.content[0]!.text)).toMatchObject({
        code: "INVALID_ARGUMENT",
        retryable: false,
      });
    }
  }
  expect(begin).not.toHaveBeenCalled();
  expect(search).not.toHaveBeenCalled();
  expect(ask).not.toHaveBeenCalled();
});

it("validates paid wire calls before resolving request services and preserves nonblank values", async () => {
  const search = mock(async () => "example");
  const ask = mock(async (_request: AgenticAskRequest) => ({
    display_markdown: "answer",
  }));
  const services = createDescriptorServices();
  services.githitsService.search = search;
  services.agenticAskService.ask = ask;
  const provider = mock(async () => services);
  const server = createMcpServer({
    metadata: { name: "test", version: "1" },
    services: provider,
  });
  const client = new Client({ name: "test", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b);
  await client.connect(a);
  try {
    for (const blank of blanks) {
      for (const [name, args] of [
        ["get_example", { query: blank }],
        ["get_example", { query: "ok", language: blank }],
        ["research", { question: blank }],
        ["research", { question: "ok", target: blank }],
        ["research", { question: "ok", thread_id: blank }],
      ] as const) {
        expect((await client.callTool({ name, arguments: args })).isError).toBe(
          true,
        );
      }
    }
    expect(provider).not.toHaveBeenCalled();
    const value = " \u0085hello\uFEFF ";
    for (const optional of [undefined, value]) {
      await client.callTool({
        name: "get_example",
        arguments: { query: value, language: optional },
      });
      await client.callTool({
        name: "research",
        arguments: { question: value, target: optional },
      });
      expect(search).toHaveBeenLastCalledWith(
        expect.objectContaining({ query: value, language: optional }),
        expect.anything(),
      );
      expect(ask).toHaveBeenLastCalledWith(
        expect.objectContaining({ question: value }),
        expect.anything(),
      );
      expect(ask.mock.calls.at(-1)?.[0].target).toBe(optional);
    }
  } finally {
    await client.close();
    await server.close();
  }
});

it("direct injected failures keep known IDs for support", async () => {
  for (const error of [
    new AgenticAskInterruptedError("run", "returned"),
    new FetchTimeoutError(1000),
  ]) {
    const ask = mock(async () => {
      throw error;
    });
    const tool = createResearchTool({ ask });
    for (const format of ["text", "json"] as const) {
      const result = await tool.handler({
        question: "why?",
        thread_id: thread,
        format,
      });
      const text = result.content[0]!.text;
      expect(text).not.toContain("Agent sessions");
      expect(text).toContain("support@githits.com");
      expect(text).toContain("may have completed");
      expect(text).not.toContain("5-10");
      expect(text).toContain(
        error instanceof FetchTimeoutError ? thread : "returned",
      );
      if (format === "json")
        expect(JSON.parse(text)).toMatchObject({
          retryable: false,
          ...(error instanceof FetchTimeoutError
            ? {}
            : { tool_call_id: "run" }),
        });
    }
    expect(ask).toHaveBeenCalledTimes(2);
  }
});

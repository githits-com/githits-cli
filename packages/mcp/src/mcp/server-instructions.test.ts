import { describe, expect, it } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createDescriptorServices, createMcpServer } from "./server.js";
import {
  MCP_SERVER_INSTRUCTIONS,
  MCP_SERVER_INSTRUCTIONS_FIRST_LINE_LIMIT,
  MCP_SERVER_INSTRUCTIONS_HOST_LIMIT,
} from "./server-instructions.js";

async function connect(instructions?: string) {
  const server = createMcpServer({
    metadata: { name: "githits-test", version: "0.0.0" },
    services: createDescriptorServices(),
    ...(instructions === undefined ? {} : { instructions }),
  });
  const client = new Client({ name: "client-test", version: "0.0.0" });
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  return client;
}

describe("MCP server instructions", () => {
  it("leads with a standalone first line that Codex renders whole", () => {
    const [firstLine] = MCP_SERVER_INSTRUCTIONS.split("\n");
    expect(firstLine?.length).toBeLessThanOrEqual(
      MCP_SERVER_INSTRUCTIONS_FIRST_LINE_LIMIT,
    );
    expect(firstLine).toStartWith("Use GitHits first");
    expect(firstLine).toEndWith(".");
  });

  it("stays well within the Claude Code instruction limit", () => {
    expect(MCP_SERVER_INSTRUCTIONS.length).toBeLessThan(
      MCP_SERVER_INSTRUCTIONS_HOST_LIMIT / 4,
    );
  });

  it("routes guide loading to the skill or quick_start", () => {
    expect(MCP_SERVER_INSTRUCTIONS).toContain("githits-mcp skill");
    expect(MCP_SERVER_INSTRUCTIONS).toContain(
      "call quick_start once per session",
    );
  });

  it("uses ASCII formatter-authored text", () => {
    expect(MCP_SERVER_INSTRUCTIONS).toMatch(/^[\x20-\x7e\n]+$/);
  });

  it("publishes default instructions and keeps a caller override", async () => {
    const defaultClient = await connect();
    expect(defaultClient.getInstructions()).toBe(MCP_SERVER_INSTRUCTIONS);
    await defaultClient.close();

    const callerClient = await connect("caller guidance");
    expect(callerClient.getInstructions()).toBe("caller guidance");
    await callerClient.close();
  });

  it("loads only quick_start up front", async () => {
    const client = await connect();
    const { tools } = await client.listTools();
    const quickStart = tools.find(({ name }) => name === "quick_start");
    expect(quickStart?._meta).toEqual({ "anthropic/alwaysLoad": true });
    for (const tool of tools.filter(({ name }) => name !== "quick_start")) {
      expect(tool._meta, tool.name).toBeUndefined();
    }
    await client.close();
  });
});

import { describe, expect, it } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { z } from "zod";
import { getMcpToolDescriptors } from "../../../packages/mcp/src/mcp/server.js";
import { EXTERNAL_CONTENT_POSTURE } from "../../../packages/mcp/src/tools/guardrails.js";
import { createContextFixtureServer } from "./fixture-server.js";
import {
  buildRoutingGuide,
  ROUTING_QUICK_START_DESCRIPTION,
} from "./routing-guide.js";

describe("context fixture MCP contract", () => {
  it("changes only bootstrap guidance in routing mode and preserves evidence-tool contracts", async () => {
    const server = createContextFixtureServer("routing");
    const client = new Client({ name: "routing-test", version: "1.0.0" });
    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    try {
      const listed = await client.listTools();
      for (const descriptor of getMcpToolDescriptors()) {
        const tool = listed.tools.find((item) => item.name === descriptor.name);
        expect(tool?.description).toBe(
          descriptor.name === "quick_start"
            ? ROUTING_QUICK_START_DESCRIPTION
            : descriptor.description,
        );
      }
      const result = await client.callTool({
        name: "quick_start",
        arguments: {},
      });
      expect(result.content).toEqual([
        { type: "text", text: buildRoutingGuide() },
      ]);
      const routingGuide = buildRoutingGuide();
      expect(routingGuide).toContain(EXTERNAL_CONTENT_POSTURE);
      expect(routingGuide).not.toContain("ALL_TOOLS");
      expect(routingGuide).toContain(
        "| List files or documentation pages in a package, repository, or explicit site | list |",
      );
      expect(routingGuide).toContain("returned by search or list | read |");
      expect(routingGuide).toContain(
        "reuse an emitted explicit site target before listing pages",
      );
      for (const retiredName of [
        ["code", "files"].join("_"),
        ["docs", "list"].join("_"),
      ]) {
        expect(routingGuide).not.toContain(retiredName);
      }
      expect(
        ROUTING_QUICK_START_DESCRIPTION.split(".")[0]?.length,
      ).toBeLessThan(79);
      const info = await client.callTool({
        name: "pkg_info",
        arguments: { target: "npm:zod" },
      });
      expect(info.isError).not.toBe(true);
      expect(JSON.stringify(info.content)).toContain(
        "not live package coverage",
      );
      const oldOnlyInfo = await client.callTool({
        name: "pkg_info",
        arguments: { registry: "npm", package_name: "zod" },
      });
      expect(oldOnlyInfo.isError).toBe(true);
      expect(JSON.stringify(oldOnlyInfo.content)).toContain(
        "CONTEXT_FIXTURE_UNSUPPORTED",
      );
      expect(JSON.stringify(oldOnlyInfo.content)).not.toContain(
        "fixed context-loading fixture",
      );
      const objectTargetInfo = await client.callTool({
        name: "pkg_info",
        arguments: {
          target: { registry: "npm", package_name: "zod" },
        },
      });
      expect(objectTargetInfo.isError).toBe(true);
      expect(JSON.stringify(objectTargetInfo.content)).toContain(
        "Invalid arguments",
      );
      expect(JSON.stringify(objectTargetInfo.content)).not.toContain(
        "fixed context-loading fixture",
      );
      const search = await client.callTool({
        name: "search",
        arguments: {
          target: "npm:express",
          query: "route handlers",
          source: "docs",
        },
      });
      expect(JSON.stringify(search.content)).toContain(
        "docs:fixture:express-routing#snapshot-1",
      );
      const docs = await client.callTool({
        name: "read",
        arguments: {
          target: "docs:fixture:express-routing#snapshot-1",
          start_line: 40,
          end_line: 48,
        },
      });
      expect(JSON.stringify(docs.content)).toContain("registration order");
      expect(
        (
          await client.callTool({
            name: "read",
            arguments: { target: "invented" },
          })
        ).isError,
      ).toBe(true);
      const code = await client.callTool({
        name: "read",
        arguments: {
          target: "github:openai/codex",
          path: "codex-rs/app-server-protocol/schema/json/ClientRequest.json",
          start_line: 3118,
          end_line: 3132,
        },
      });
      expect(JSON.stringify(code.content)).toContain("call_id");
      const upgrade = {
        registry: "npm",
        package_name: "zod",
        current_version: "4.3.6",
        target_version: "4.4.3",
      };
      expect(
        (
          await client.callTool({
            name: "pkg_upgrade_review",
            arguments: upgrade,
          })
        ).isError,
      ).not.toBe(true);
      expect(
        (
          await client.callTool({
            name: "pkg_upgrade_review",
            arguments: { ...upgrade, current_version: "4.0.0" },
          })
        ).isError,
      ).toBe(true);
    } finally {
      await client.close();
      await server.close();
    }
  });
  it("exposes production descriptions and schemas while bounding fixture evidence", async () => {
    const server = createContextFixtureServer();
    const client = new Client({ name: "context-test", version: "1.0.0" });
    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    try {
      const listed = await client.listTools();
      const expected = getMcpToolDescriptors();
      expect(listed.tools.map((t) => t.name)).toEqual(
        expected.map((t) => t.name),
      );
      for (const descriptor of expected) {
        const tool = listed.tools.find((t) => t.name === descriptor.name);
        expect(tool?.description).toBe(descriptor.description);
        const schema = z.toJSONSchema(z.object(descriptor.schema), {
          target: "draft-7",
          io: "input",
        });
        // SDK includes its JSON-schema dialect marker; compare the wire arguments.
        const properties: unknown = tool?.inputSchema.properties;
        expect(properties).toEqual(schema.properties);
        expect(tool?.inputSchema.required).toEqual(schema.required);
      }
      const result = await client.callTool({
        name: "grep",
        arguments: {
          targets: [{ target: "github:openai/codex" }],
          pattern: "tool_search",
        },
      });
      expect(result.isError).not.toBe(true);
      const objectTarget = await client.callTool({
        name: "grep",
        arguments: {
          targets: [
            { target: { repo_url: "https://github.com/openai/codex" } },
          ],
          pattern: "tool_search",
        },
      });
      expect(objectTarget.isError).toBe(true);
      expect(JSON.stringify(objectTarget.content)).toContain(
        "Invalid arguments",
      );
      expect(JSON.stringify(objectTarget.content)).not.toContain(
        "fixed context-loading fixture",
      );
      expect(JSON.stringify(result.content)).toContain(
        "fixed context-loading fixture",
      );
      const unsupported = await client.callTool({
        name: "grep",
        arguments: {
          targets: [{ target: "github:openai/codex" }],
          pattern: "different",
        },
      });
      expect(unsupported.isError).toBe(true);
    } finally {
      await client.close();
      await server.close();
    }
  });
});

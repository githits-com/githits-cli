import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import {
  memorySkillFiles,
  SkillsExtension,
} from "@modelcontextprotocol/server/ext/skills";
import {
  createDescriptorServices,
  createMcpServer,
  STABLE_MCP_TOOL_FACTORIES,
} from "../packages/mcp/src/mcp/server.ts";
import { readMcpContract } from "./mcp-call.ts";

interface McpContract {
  serverInstructions: string;
  quickStart: string;
  tools: Tool[];
}

const CONTRACT = "crates/githits-tools/data/mcp-contract.json";
const SKILL = "skills/githits-mcp/SKILL.md";
const ROOT = new URL("../", import.meta.url);

async function projectContract(): Promise<McpContract> {
  const services = createDescriptorServices();
  const callableDescriptions = new Map(
    STABLE_MCP_TOOL_FACTORIES.map((create) => {
      const { name, description } = create(services);
      return [name, description];
    }),
  );
  const peer = { name: "githits-contract", version: "0.0.0" };
  const server = createMcpServer({ metadata: peer, services });
  const client = new Client(peer);
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();

  try {
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    const {
      tools: wireTools,
      guide,
      instructions,
    } = await readMcpContract(client);
    if (!instructions) {
      throw new Error("The shared MCP contract requires server instructions");
    }
    if (wireTools.length !== callableDescriptions.size) {
      throw new Error(
        "The shared MCP contract requires all stable descriptors",
      );
    }
    const tools = wireTools.map((tool) => {
      const description = callableDescriptions.get(tool.name);
      if (description === undefined || description !== tool.description) {
        throw new Error(`MCP description composition changed for ${tool.name}`);
      }
      return { ...tool, description };
    });
    return {
      serverInstructions: instructions,
      quickStart: guide,
      tools,
    };
  } finally {
    await client.close();
    await server.close();
  }
}

async function generate(check: boolean): Promise<void> {
  const contract = await projectContract();
  const skill = (await Bun.file(new URL(SKILL, ROOT)).text()).replaceAll(
    "\r\n",
    "\n",
  );
  const separator = "\n---\n\n";
  const frontmatterEnd = skill.indexOf(separator);
  if (!skill.startsWith("---\n") || frontmatterEnd === -1) {
    throw new Error("The public githits-mcp skill must have YAML frontmatter");
  }
  const frontmatter = skill.slice(0, frontmatterEnd + separator.length);
  const markdown = `${frontmatter + contract.quickStart}\n`;
  const catalog = await SkillsExtension.load(
    memorySkillFiles({ "githits-mcp/SKILL.md": markdown }),
    { strict: true },
  );
  const [entry] = catalog.entries;
  if (!entry || catalog.entries.length !== 1) {
    throw new Error("The shared MCP contract requires one githits-mcp skill");
  }
  const outputs = [
    [
      CONTRACT,
      `${JSON.stringify({ ...contract, skill: { entry, markdown } }, null, 2)}\n`,
    ],
    [SKILL, markdown],
  ] as const;
  const stale: string[] = [];
  for (const [path, content] of outputs) {
    const file = Bun.file(new URL(path, ROOT));
    if (check) {
      if (!(await file.exists()) || (await file.text()) !== content)
        stale.push(path);
    } else {
      await Bun.write(file, content);
    }
  }
  if (stale.length) {
    throw new Error(
      `Run bun run plugins:generate to update ${stale.join(", ")}`,
    );
  }
}

if (import.meta.main) {
  await generate(process.argv.includes("--check"));
}

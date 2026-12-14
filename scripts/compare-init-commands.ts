// The Rust test starts this oracle in a fresh home with only stub agents on PATH.
import { renameSync, writeFileSync } from "node:fs";
import {
  type AgentDefinition,
  getInitAgentDefinitions,
  scanAgents,
} from "../src/commands/init/agent-definitions.js";
import {
  executeCliSetup,
  executeCliUninstall,
} from "../src/commands/init/setup-handlers.js";
import {
  ExecServiceImpl,
  normalizeSpawnCommand,
} from "../src/services/exec-service.js";
import { FileSystemServiceImpl } from "../src/services/filesystem-service.js";

const [id, profile, action] = process.argv.slice(2);
if (!process.env.INIT_FIXTURE || (profile !== "local" && profile !== "remote"))
  throw new Error("Missing isolated fixture");
const fs = new FileSystemServiceImpl();
const exec = new ExecServiceImpl();
const definition = getInitAgentDefinitions(profile).find((a) => a.id === id);

async function scan(): Promise<AgentDefinition> {
  if (!definition) throw new Error(id);
  const result = await scanAgents([definition], fs, exec);
  const agent = result.needsSetup[0] ?? result.alreadyConfigured[0];
  if (!agent) throw new Error("Stub unavailable");
  return agent;
}
async function run(): Promise<unknown> {
  const agent = await scan();
  const status = agent.resolvedSetupCheckStatus;
  if (
    status === "probe_failed" ||
    (status === "disabled" && action === "install")
  )
    return null;
  const setup = agent.resolvedSetupConfig;
  const removal = agent.getUninstallConfig?.(fs, agent.resolvedSetupContext);
  if (setup?.method !== "cli" || removal?.method !== "cli")
    throw new Error("Not a command route");
  if (process.env.INIT_FIXTURE === "vanished")
    renameSync("../agent & tools", "../gone");
  const result =
    action === "install"
      ? await executeCliSetup(setup, fs, exec)
      : await executeCliUninstall(removal, fs, exec);
  const { status: outcome, changes } = result;
  const verification =
    outcome === "failed" || outcome === "not_configured"
      ? undefined
      : (await scan()).resolvedSetupCheckStatus;
  const mismatch =
    verification &&
    verification !== (action === "install" ? "configured" : "not_configured");
  return {
    outcome: mismatch ? "verification_failed" : outcome,
    changes,
    windows: (action === "install" ? setup : removal).commands.map(
      ({ command, args }) =>
        normalizeSpawnCommand(command, args, "win32").args.at(-1),
    ),
    error: outcome === "failed" ? result.message : null,
    warnings: ("warnings" in result && result.warnings) || [],
    verification: mismatch ? verification : null,
  };
}
writeFileSync("result.json", JSON.stringify(await run()));

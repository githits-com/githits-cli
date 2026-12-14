// The Rust test starts this oracle in a fresh home with only stub agents on PATH.

import { renameSync, writeFileSync } from "node:fs";
import {
  type AgentDefinition,
  type CliCommand,
  getAgentSetupConfig,
  getInitAgentDefinitions,
  scanAgents,
} from "../src/commands/init/agent-definitions.js";
import { inspectCompositeRemoval } from "../src/commands/init/init.js";
import {
  executeCliSetup,
  executeCliUninstall,
  executeCompositeSetup,
  executeCompositeUninstall,
  executeConfigFileSetup,
  executeConfigFileUninstall,
  getConfigUninstallCheckStatus,
  getSetupCheckStatus,
  type SetupCheckStatus,
  type SetupResult,
  type UninstallResult,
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
const scope = process.env.INIT_SCOPE === "project" ? "project" : "user";
const definition = getInitAgentDefinitions(
  action === "remove" ? "local" : profile,
).find((a) => a.id === id);

async function scan(): Promise<AgentDefinition> {
  if (!definition) throw new Error(id);
  const result = await scanAgents([definition], fs, exec, { scope });
  const agent =
    result.needsSetup[0] ??
    result.alreadyConfigured[0] ??
    result.notDetected[0];
  if (!agent) throw new Error("Stub unavailable");
  return agent;
}
async function run(): Promise<unknown> {
  const projectRemoval = scope === "project" && action === "remove";
  const agent = projectRemoval ? definition : await scan();
  if (!agent) throw new Error(id);
  const status = agent.resolvedSetupCheckStatus;
  const setup =
    agent.resolvedSetupConfig ?? getAgentSetupConfig(agent, fs, scope);
  if (!setup) throw new Error("Missing setup");
  const fileOnly =
    projectRemoval ||
    (action === "remove" && id === "pi" && !agent.resolvedSetupConfig);
  const steps = setup.method === "composite" ? setup.steps : [setup];
  const file = steps.find((step) => step.method === "config-file");
  const adapter = steps.find((step) => step.method === "cli");
  const removal =
    fileOnly || setup.method === "config-file"
      ? file
      : agent.getUninstallConfig?.(fs, agent.resolvedSetupContext);
  if (
    process.env.INIT_FIXTURE === "vanished" ||
    process.env.INIT_FIXTURE === "lost-probe"
  )
    renameSync("../agent & tools", "../gone");
  let commands: CliCommand[] = [];
  let result: SetupResult | UninstallResult;
  if (action === "install") {
    if (status === "probe_failed" || status === "disabled") return null;
    commands = steps.flatMap((step) =>
      step.method === "cli" ? step.commands : [],
    );
    switch (setup.method) {
      case "cli":
        result = await executeCliSetup(setup, fs, exec);
        break;
      case "composite":
        result = await executeCompositeSetup(setup, fs, exec);
        break;
      case "config-file":
        result = await executeConfigFileSetup(setup, fs);
        break;
      default:
        throw new Error("Unexpected setup");
    }
  } else {
    switch (removal?.method) {
      case "cli":
        if (status === "probe_failed") return null;
        commands = removal.commands;
        result = await executeCliUninstall(removal, fs, exec);
        break;
      case "composite":
        if (!adapter) throw new Error("Missing adapter");
        if ((await getSetupCheckStatus(adapter, fs, exec)) === "probe_failed") {
          if (
            !file ||
            (await getConfigUninstallCheckStatus(file, fs)).status !==
              "configured"
          )
            return null;
          const partial = await executeConfigFileUninstall(file, fs);
          const check = adapter.check;
          if (check?.kind !== "command") throw new Error("Missing command");
          result = {
            ...partial,
            status: "failed",
            message: `Cannot inspect ${agent.name}: ${check.command} ${check.args.join(" ")} failed. Adapter removal skipped.`,
          };
          break;
        }
        commands = removal.steps.flatMap(({ step }) =>
          step.method === "cli" ? step.commands : [],
        );
        result = await executeCompositeUninstall(removal, fs, exec);
        break;
      case "config-file":
        result = await executeConfigFileUninstall(removal, fs);
        break;
      default:
        throw new Error("Unexpected removal");
    }
  }
  const { status: outcome, changes } = result;
  let verification: SetupCheckStatus | undefined;
  if (outcome !== "failed") {
    if (
      action === "remove" &&
      removal?.method === "composite" &&
      setup.method === "composite"
    ) {
      verification = (await inspectCompositeRemoval(agent, setup, fs, exec))
        .status;
    } else if (
      action === "install" ||
      (removal?.method === "cli" &&
        (outcome === "removed" || id === "codex-cli"))
    ) {
      verification = (await scan()).resolvedSetupCheckStatus;
    }
  }
  const mismatch =
    verification &&
    verification !== (action === "install" ? "configured" : "not_configured");
  return {
    outcome: mismatch ? "verification_failed" : outcome,
    changes,
    windows: commands.map(({ command, args }) =>
      normalizeSpawnCommand(command, args, "win32").args.at(-1),
    ),
    error:
      outcome === "failed"
        ? process.env.INIT_FIXTURE === "file-failure"
          ? "invalid_config"
          : result.message
        : null,
    warnings: ("warnings" in result && result.warnings) || [],
    verification: mismatch ? verification : null,
  };
}
writeFileSync("result.json", JSON.stringify(await run()));

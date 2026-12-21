// The Rust test starts this oracle in a fresh home with only stub agents on PATH.

import { renameSync, writeFileSync } from "node:fs";
import {
  type AgentDefinition,
  agentDefinitions,
  type CliCommand,
  getAgentSetupConfig,
  getInitAgentDefinitions,
  scanAgents,
} from "../src/commands/init/agent-definitions.js";
import {
  checkFailure,
  inspectCompositeRemoval,
} from "../src/commands/init/init.js";
import { formatPiInspectionSummary } from "../src/commands/init/setup-format.js";
import {
  executeCliSetup,
  executeCliUninstall,
  executeCompositeSetup,
  executeCompositeUninstall,
  executeConfigFileSetup,
  executeConfigFileUninstall,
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
const definition = (
  action === "remove" ? agentDefinitions : getInitAgentDefinitions(profile)
).find((a) => a.id === id);

// Post-setup verification checks the written entry, never a Claude plugin.
async function scan(reusePlugins = true): Promise<AgentDefinition> {
  if (!definition) throw new Error(id);
  const result = await scanAgents([definition], fs, exec, {
    scope,
    reusePlugins,
  });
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
      case "composite": {
        if (setup.method !== "composite") throw new Error("Missing adapter");
        const inspection = await inspectCompositeRemoval(
          agent,
          setup,
          fs,
          exec,
        );
        if (inspection.status === "probe_failed" && inspection.piFailure) {
          if (!inspection.verifiedFile) return null;
          const partial = await executeConfigFileUninstall(
            inspection.verifiedFile,
            fs,
          );
          result = {
            ...partial,
            status: "failed",
            message: formatPiInspectionSummary(
              inspection.piFailure,
              "npx -y githits@latest uninstall --yes",
            ),
          };
          break;
        }
        commands = removal.steps.flatMap(({ step }) =>
          step.method === "cli" ? step.commands : [],
        );
        result = await executeCompositeUninstall(removal, fs, exec);
        break;
      }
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
    } else if (action === "install" || removal?.method === "cli") {
      verification = (await scan(false)).resolvedSetupCheckStatus;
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
        ? "failedCheck" in result && result.failedCheck
          ? checkFailure(agent, fs, "before", result.failedCheck)
          : result.message
        : null,
    warnings: ("warnings" in result && result.warnings) || [],
    verification: mismatch ? verification : null,
  };
}
writeFileSync("result.json", JSON.stringify(await run()));

// Run by the host crate with the same isolated home and PATH as the native probes.
import {
  detectAgentAvailability,
  getAgentSetupConfig,
  getInitAgentDefinitions,
  scanAgents,
} from "../src/commands/init/agent-definitions.js";
import {
  GITHITS_SKILL_CATALOG,
  getSkillFilePaths,
} from "../src/commands/init/guidance-assets.js";
import { ExecServiceImpl } from "../src/services/exec-service.js";
import { FileSystemServiceImpl } from "../src/services/filesystem-service.js";

function shape(value: Record<string, unknown>): string {
  if ("exposure" in value) return "url" in value ? "PiNativeHttp" : "PiNative";
  if ("lifecycle" in value) return "url" in value ? "PiHttp" : "Pi";
  if (value.transport === "http") return "DevinHttp";
  if ("source" in value) return "Zed";
  if ("serverUrl" in value) return "ServerUrl";
  if ("httpUrl" in value) return "HttpUrl";
  if ("auth" in value) return "Oauth";
  switch (value.type) {
    case "local":
      return "Array";
    case "remote":
      return "Remote";
    case "stdio":
      return "Typed";
    case "http":
      return "Http";
    case "streamableHttp":
      return "StreamableHttp";
    default:
      return "url" in value ? "Url" : "Stdio";
  }
}

const fs = new FileSystemServiceImpl();
const exec = new ExecServiceImpl();
const results = [];
const scans = new Map<string, unknown[]>();
for (const mode of ["local", "remote", "preserve"] as const) {
  for (const scope of ["user", "project"] as const) {
    const scan = await scanAgents(getInitAgentDefinitions(mode), fs, exec, {
      scope,
    });
    for (const agent of [
      ...scan.alreadyConfigured,
      ...scan.needsSetup,
      ...scan.notDetected,
      ...(scan.manualSetup ?? []),
      ...scan.unsupported.map((item) => item.agent),
    ]) {
      const row = scans.get(agent.id) ?? [];
      row.push([
        agent.setupProfile,
        agent.resolvedSetupCheckStatus ??
          (agent.legacyDesktopConfigured !== undefined
            ? "manual"
            : scan.notDetected.includes(agent)
              ? "not_detected"
              : "unsupported"),
        agent.legacyDesktopConfigured ?? null,
      ]);
      scans.set(agent.id, row);
    }
  }
}
for (const agent of getInitAgentDefinitions("local")) {
  const { detected, setupContext } = await detectAgentAvailability(
    agent,
    fs,
    exec,
  );
  const routes = [];
  for (const profile of ["local", "remote"] as const) {
    const definition = getInitAgentDefinitions(profile).find(
      (item) => item.id === agent.id,
    );
    if (!definition) throw new Error(agent.id);
    for (const scope of ["user", "project"] as const) {
      const setup = getAgentSetupConfig(definition, fs, scope, setupContext);
      if (!setup) {
        routes.push(null);
        continue;
      }
      const file =
        setup.method === "composite"
          ? setup.steps.find((step) => step.method === "config-file")
          : setup;
      if (file?.method !== "config-file" && file?.method !== "cli")
        throw new Error(agent.id);
      const path =
        file.configPath ??
        (file.method === "cli" && file.check?.kind === "file"
          ? file.check.path
          : undefined);
      routes.push({
        path,
        method: setup.method,
        http: definition.mcpTransport === "http",
        ...(file.method === "config-file" && {
          key: file.serversKey,
          server: file.serverName,
          format: file.format ?? "json",
          shape: shape(file.serverConfig),
          entry: file.serverConfig,
        }),
      });
    }
  }
  results.push({
    id: agent.id,
    name: agent.name,
    detected,
    command: setupContext?.command ?? null,
    paths: agent.detectPaths?.(fs) ?? [],
    directory: agent.directoryUrl ?? null,
    unsupported:
      agent.projectSetup?.supported === false
        ? agent.projectSetup.reason
        : null,
    routes,
    scans: scans.get(agent.id),
  });
}
const skills = GITHITS_SKILL_CATALOG.flatMap(({ name }) =>
  getSkillFilePaths(name).map((path) => `${name}/${path}`),
).sort();
console.log(JSON.stringify({ hosts: results, skills }));

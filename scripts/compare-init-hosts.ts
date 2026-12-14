// Run by the host crate with the same isolated home and PATH as the native probes.
import {
  detectAgentAvailability,
  getAgentSetupConfig,
  getInitAgentDefinitions,
} from "../src/commands/init/agent-definitions.js";
import { ExecServiceImpl } from "../src/services/exec-service.js";
import { FileSystemServiceImpl } from "../src/services/filesystem-service.js";

function shape(value: Record<string, unknown>): string {
  if ("lifecycle" in value) return "url" in value ? "PiHttp" : "Pi";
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
  });
}
console.log(JSON.stringify(results));

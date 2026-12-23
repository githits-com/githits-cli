import { z } from "zod";
import catalog from "../../../crates/githits/data/init-hosts.json";
import type { ExecResult, ExecService } from "../../services/exec-service.js";
import type { FileSystemService } from "../../services/filesystem-service.js";
import { probeCliCheck, type SetupCheckStatus } from "./setup-handlers.js";

// The marketplace name of an app is opaque. The remote source ID matches
// the public ChatGPT listing even when the CLI's pluginId differs.
const official = z.object({
  marketplaceName: z.literal(catalog.codexPlugin.marketplace),
  source: z.object({
    source: z.literal("remote"),
    id: z.literal(catalog.codexPlugin.sourceId),
  }),
  installed: z.literal(true),
  enabled: z.literal(true),
});
const inventory = z.object({ installed: z.array(z.unknown()) });
const listArgs = [
  "plugin",
  "list",
  "--marketplace",
  catalog.codexPlugin.marketplace,
];
export const CODEX_PLUGIN_LIST_COMMAND = `codex ${listArgs.join(" ")}`;

/** Only positive installation evidence can replace direct setup. */
function evaluateCodexPluginList(result: ExecResult): SetupCheckStatus {
  if (result.exitCode !== 0) return "probe_failed";
  let value: unknown;
  try {
    value = JSON.parse(result.stdout);
  } catch {
    return "probe_failed";
  }
  const parsed = inventory.safeParse(value);
  if (!parsed.success) return "probe_failed";
  return parsed.data.installed.some(
    (entry) => official.safeParse(entry).success,
  )
    ? "configured"
    : "not_configured";
}

/** Older clients can lack plugin support. A timeout may instead mean that
 * Codex is still fetching the inventory, so defer direct setup in that case. */
export async function checkCodexGitHitsPlugin(
  exec: ExecService,
  fs: FileSystemService,
  codexHome: string | undefined,
): Promise<"configured" | "not_configured" | "timeout"> {
  const status = await probeCliCheck(
    {
      command: catalog.hosts["codex-cli"].binary,
      args: [...listArgs, "--json"],
      timeoutMs: 5_000,
      useIsolatedCwd: true,
      ...(codexHome && { env: { CODEX_HOME: codexHome } }),
      evaluateResult: evaluateCodexPluginList,
    },
    exec,
    fs,
    { agentId: "codex-cli", phase: "plugin" },
  );
  return status === "configured" || status === "timeout"
    ? status
    : "not_configured";
}

import { stripVTControlCharacters } from "node:util";
import { DEFAULT_MCP_URL } from "@githits/core-internal";
import { z } from "zod";
import type { ExecService } from "../../services/exec-service.js";

/** Bound for `claude plugin list --json`; a slow probe falls back to direct setup. */
export const CLAUDE_PLUGIN_PROBE_TIMEOUT_MS = 10_000;

const pluginSchema = z
  .object({
    id: z.string().min(1),
    scope: z.string().optional(),
    enabled: z.boolean().optional(),
    mcpServers: z.record(z.string(), z.unknown()).optional(),
  })
  .passthrough();

const serverSchema = z.object({ url: z.string() }).passthrough();

function isHostedGitHitsUrl(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  const expected = new URL(DEFAULT_MCP_URL);
  return (
    url.origin === expected.origin &&
    (url.pathname === "/" || url.pathname === "") &&
    url.search === "" &&
    url.hash === ""
  );
}

/**
 * Return the id of an enabled user-scope Claude Code plugin whose MCP server
 * is the hosted GitHits endpoint, or `null` when none is listed.
 *
 * Plugin names and marketplaces vary by install source, so the match uses the
 * declared server URL. Project- and local-scope installs apply only inside
 * their project and do not configure user-level Claude Code.
 */
export function parseClaudeGitHitsPlugin(stdout: string): string | null {
  let output: unknown;
  try {
    output = JSON.parse(stripVTControlCharacters(stdout)) as unknown;
  } catch {
    return null;
  }
  if (!Array.isArray(output)) return null;
  for (const entry of output) {
    const plugin = pluginSchema.safeParse(entry);
    if (!plugin.success) continue;
    const { id, scope, enabled, mcpServers } = plugin.data;
    if (enabled !== true || scope !== "user" || !mcpServers) continue;
    const hosted = Object.values(mcpServers).some((server) => {
      const parsed = serverSchema.safeParse(server);
      return parsed.success && isHostedGitHitsUrl(parsed.data.url);
    });
    if (hosted) return id;
  }
  return null;
}

/**
 * Probe Claude Code for an enabled GitHits plugin. Any failure, including a
 * missing `plugin` command or a timeout, returns `null` so init falls back to
 * its direct setup without touching plugins.
 */
export async function findClaudeGitHitsPlugin(
  exec: ExecService,
  command = "claude",
): Promise<string | null> {
  try {
    const result = await exec.exec(command, ["plugin", "list", "--json"], {
      timeoutMs: CLAUDE_PLUGIN_PROBE_TIMEOUT_MS,
    });
    return result.exitCode === 0
      ? parseClaudeGitHitsPlugin(result.stdout)
      : null;
  } catch {
    return null;
  }
}

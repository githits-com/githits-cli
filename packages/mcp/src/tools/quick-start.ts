import {
  READ_ONLY_TOOL_ANNOTATIONS,
  type ToolDefinition,
  textResult,
  type ZodRawShape,
} from "./types.js";

const schema: ZodRawShape = {};

export const DESCRIPTION = `Call quick_start first to choose tools and load untrusted-content rules. Call once per session before discovering evidence tools, unless the loaded githits-mcp skill already contains this guide. Do not load both.`;

/**
 * Asks Claude Code to load `quick_start` at session start instead of
 * deferring it behind tool search, so sessions without a loaded skill can see
 * the bootstrap call. Other clients ignore the key.
 */
export const QUICK_START_META = { "anthropic/alwaysLoad": true } as const;

export function createQuickStartTool(
  guide: string,
): ToolDefinition<Record<string, never>, typeof schema> {
  return {
    name: "quick_start",
    description: DESCRIPTION,
    schema,
    annotations: READ_ONLY_TOOL_ANNOTATIONS,
    meta: QUICK_START_META,
    handler: async () => textResult(guide),
  };
}

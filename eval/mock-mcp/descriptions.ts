/** Compose evidence descriptions as the production MCP server does. */
export function composeEvalMcpDescription(
  base: string,
  guardrail: string,
  includeGuardrail: boolean,
): string {
  return includeGuardrail ? `${base}\n\n${guardrail}` : base;
}

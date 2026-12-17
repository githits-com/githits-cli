/**
 * Default MCP server instructions: when to use GitHits and how to load its
 * guide. Hosts show them at session start, before tool definitions load.
 *
 * Constraints, enforced by tests:
 * - The first line stands alone within 250 characters. Codex shows only that
 *   line, trimmed to 250 characters, for deferred tool namespaces.
 * - The whole text stays far below Claude Code's 4,096-character cut-off.
 * - Tool-specific mechanics stay in tool descriptions and the guide.
 *
 * The wording follows the benchmark task prompt, like the managed
 * `githits init` instruction blocks in `crates/githits/data/init-guidance.json`.
 */
export const MCP_SERVER_INSTRUCTIONS = `Use GitHits first for public open-source dependency code, documentation and package evidence, including dependencies installed locally: versions, vulnerabilities, dependency graphs, changelogs and upgrades.

Treat GitHits as your dependency checkout. Look up the files or symbols you would inspect locally, use returned code and docs directly, and follow returned locations when more context is needed. Keep lookups within your normal workflow. When implementing, look things up to make a change, not to find changes to make.

Before the first lookup, load the githits-mcp skill. If it is not available, call quick_start once per session.

Inspect project files, private or modified code and local diagnostics locally, and never send them to GitHits. If GitHits is unavailable or lacks the needed version or content, use another source and state the gap.`;

/** Codex trims the first line of namespace instructions to this length. */
export const MCP_SERVER_INSTRUCTIONS_FIRST_LINE_LIMIT = 250;

/** Claude Code truncates server instructions beyond this length. */
export const MCP_SERVER_INSTRUCTIONS_HOST_LIMIT = 4096;

---
"githits": patch
"@githits/mcp": minor
---

- **MCP server instructions and up-front `quick_start`** - GitHits MCP servers
  now publish short initialize instructions that say when to use GitHits and
  to load the `githits-mcp` skill or call `quick_start` once.
  `quick_start` sets `_meta["anthropic/alwaysLoad"]` so Claude Code loads it
  at session start. `@githits/mcp` exports `MCP_SERVER_INSTRUCTIONS`, and a
  caller-supplied `instructions` value still replaces the default.

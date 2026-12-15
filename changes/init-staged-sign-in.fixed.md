---
"githits": patch
"@githits/mcp": none
---

- **Sign-in after staged setup** - `init --install-agents` keeps sign-in steps for working hosted connections when another tool fails. It checks GitHits CLI sign-in only for usable local MCP changes, explains invalid token overrides and recommends `login --force` if a refreshed session could not be saved. Claude Desktop setup shows the required directory action without claiming installation succeeded.

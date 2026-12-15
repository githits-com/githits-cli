---
"githits": patch
"@githits/mcp": none
---

- **MCP setup** - Claude Code and Gemini CLI user setup now repairs the capitalization of an existing hosted GitHits entry without adding a second server. If the name conflicts with another entry or the settings differ from the hosted defaults, setup asks you to resolve the name before making changes. If setup removes the entry and cannot replace it, it shows how to restore it or retry. Setup and uninstall errors name the failed host command.

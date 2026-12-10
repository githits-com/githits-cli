---
"githits": patch
"@githits/mcp": none
---

- **Local request sessions** - Tool API and progress relay requests from the CLI and stdio MCP share a session ID across shells in one macOS or Linux terminal. Codex calls group by thread, and Windows Terminal uses its session marker. Automatically chosen IDs may change on upgrade. Set `GITHITS_SESSION_ID` to choose a stable label.

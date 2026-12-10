---
"githits": patch
"@githits/mcp": none
---

- **Local request sessions** - CLI and stdio MCP requests share a session ID across shells in one macOS or Linux terminal. Codex calls group by thread, and Windows Terminal uses its session marker. Automatically chosen IDs may change on upgrade. Set `GITHITS_SESSION_ID` to choose a stable label.

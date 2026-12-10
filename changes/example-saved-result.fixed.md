---
"githits": patch
"@githits/mcp": patch
---

- **Saved example identity and timeouts** - Use the saved footer's solution ID. After a timeout, the CLI points to Agent sessions in the selected web app and tells users to allow 5-10 minutes for the example to appear. MCP tells agents to avoid automatic resubmission and ask the user to check Agent sessions. The Rust hosts also give this guidance for other failures where delivery was uncertain.

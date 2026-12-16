---
"githits": none
"@githits/mcp": none
---

- **Native setup** - The guided sign-in adapter keeps checking a tool's status when the tool handles Ctrl-C and exits with an ordinary failure. A new Ctrl-C during that check cancels the remaining sign-ins. Ctrl-C during the first sign-in checks no longer starts the next tool's command.

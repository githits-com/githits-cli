---
"githits": patch
"@githits/mcp": none
---

- **Keep sessions usable after a failed sign-in** - A failed `githits login --force` preserves an existing session's usable registration. Cleanup for a rejected client also preserves a newer session saved by another sign-in.

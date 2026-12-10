---
"githits": patch
"@githits/mcp": none
---

- **Retry a sign-in that could not be saved** - If browser sign-in succeeds but the CLI cannot save credentials, the CLI tells you to run `githits login --force` once credential storage is writable.

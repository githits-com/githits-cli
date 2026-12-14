---
"githits": patch
"@githits/mcp": patch
---

- **GitHits sign-in** - CLI help, setup, storage warnings and diagnostics now describe GitHits sign-in in plain language. CLI and MCP errors identify the sign-in service when it times out or cannot be reached. Sign-in replaces an unusable saved callback only after the new sign-in succeeds. Missing saved client details now return `AUTH_REQUIRED` instead of `UNKNOWN` in CLI JSON, with the local source and a command to sign in again.

---
"githits": patch
"@githits/mcp": none
---

- **Settings sign-in** - Both CLIs reject invalid Accounts URLs before browser sign-in. Settings and doctor use the same normalized base and flag invalid overrides without displaying them. The native CLI rejects non-Unicode Accounts overrides and preserves the invalid environment error code.

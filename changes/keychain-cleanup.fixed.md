---
"githits": patch
"@githits/mcp": none
---

- **Keychain cleanup** - Linux file-mode logout warns when duplicate credentials need manual removal. On Windows, sign-in stops if it cannot locate old credential chunks before a timeout, keeping them reachable for logout.

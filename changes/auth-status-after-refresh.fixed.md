---
"githits": patch
"@githits/mcp": none
---

- **Auth status after a refresh** - `githits auth status` reports a just-refreshed sign-in without reading the credential store again, so a keychain that stalls after the refresh no longer makes the command fail.

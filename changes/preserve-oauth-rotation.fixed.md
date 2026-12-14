---
"githits": patch
"@githits/mcp": none
---

- **Rotated sign-in credentials** - After the server accepts a token refresh, the CLI saves the new credentials even when the keychain stalls or cannot be read, so a slow keychain no longer signs you out. CLI versions older than 0.6.4 are unsupported.

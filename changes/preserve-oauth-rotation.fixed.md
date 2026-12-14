---
"githits": patch
"@githits/mcp": none
---

- **Rotated sign-in credentials** - After the server accepts a token refresh, the CLI saves the new credentials even when the keychain stalls or cannot be read, so a slow keychain no longer signs you out. If the new credentials cannot be saved, the current command still completes and the CLI says once that you need to sign in again. A keychain write or delete that waits on a system prompt now shows the waiting notice. CLI versions older than 0.6.4 are unsupported.

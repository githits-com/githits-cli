---
"githits": patch
"@githits/mcp": none
---

- **Keychain timeout recovery** - File-mode logout completes when a read from the inactive keychain times out and local files are removed. Proactive refresh can keep using a valid token from the current session when credentials are temporarily unavailable, and excludes tokens rejected by OAuth. An automatic sign-in that hits a keychain deadline while saving credentials reports a retryable timeout and explains how to retry sign-in.

---
"githits": patch
"@githits/mcp": none
---

- **Keychain timeout recovery** - File-mode logout completes when a read from the inactive keychain times out and local files are removed. A keychain read deadline during refresh or credential cleanup remains visible and gives unlock or approval guidance. An automatic sign-in that hits a keychain deadline while saving credentials reports a retryable timeout and explains how to retry sign-in.

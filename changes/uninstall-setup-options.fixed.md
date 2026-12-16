---
"githits": patch
"@githits/mcp": none
---

- **Uninstall** - `githits init uninstall` rejects setup-only flags before making changes. Previously, `--install-agents cursor --yes` could remove GitHits from every configured tool. Invalid init arguments now include `retryable: false` in JSON errors.

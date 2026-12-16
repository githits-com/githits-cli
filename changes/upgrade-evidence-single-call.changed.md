---
"githits": patch
"@githits/mcp": patch
---

- **Faster upgrade reviews** - `githits pkg upgrade-review` and `pkg_upgrade_review` fetch matching changelog statements for up to 30 upgrades in one request, eliminating sequential page requests for large ranges.

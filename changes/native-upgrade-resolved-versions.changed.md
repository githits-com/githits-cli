---
"githits": none
"@githits/mcp": none
---

- **Native upgrade reviews name the release they used** - `githits pkg upgrade-review` and MCP `pkg_upgrade_review` show the release behind `latest`, a short version or a wildcard together with the request, and JSON adds `currentResolvedVersion` and `targetResolvedVersion`, each when that release was found. An entry that cannot be found says `Not reviewed` with the reason instead of listing zero findings.

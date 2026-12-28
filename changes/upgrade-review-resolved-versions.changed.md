---
"githits": minor
"@githits/mcp": minor
---

- **Upgrade reviews accept `latest`, short versions and wildcards, and name the release they used** - Either version in `githits pkg upgrade-review` and MCP `pkg_upgrade_review` can be exact, `latest`, short such as `5` or `0.9`, or a wildcard such as `5.x`. The report shows the release and what you asked for, as in `npm:express 4.17.1 -> 5.1.0 (requested 5.1) (major)`, and its follow-up commands use that release. JSON adds `currentResolvedVersion` and `targetResolvedVersion` next to the requested `currentVersion` and `targetVersion`. When a version or package cannot be found, that entry says `Not reviewed` with the reason instead of listing zero findings, and the rest of the batch is still reviewed.

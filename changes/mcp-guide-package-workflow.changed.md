---
"githits": patch
"@githits/mcp": patch
---

- **Package guidance in the MCP guide** - The guide returned by `quick_start` and the `githits-mcp` skill now include a "Packages and dependencies" section: when to inspect the workspace, how to keep dependency reviews focused, what to report for the shipped build, how to check advisories (including a named CVE or GHSA through `pkg_vulns`), how to choose a dependency, and how to review and test upgrades starting from `pkg_upgrade_review`.

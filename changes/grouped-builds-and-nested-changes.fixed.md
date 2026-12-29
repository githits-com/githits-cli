---
"githits": patch
"@githits/mcp": patch
---

- **Easier to read builds, release notes and upgrade reasons** - `githits pkg vulns` and MCP `pkg_vulns` list the verified distribution builds of a bundled library on one line, as in `Verified distribution builds: centos:7 krb5-libs 0:1.15.1-50.el7, 0:1.15.1-51.el7_9 (x86_64)`, instead of repeating the platform and package for each. With `--verbose` (MCP `verbose=true`), a suggested upgrade no longer starts with a general `Undecided:` reason when the entries below it give the exact reason for each advisory. `githits pkg upgrade-review` and MCP `pkg_upgrade_review` show nested items of a release note as an indented list instead of running them together in one paragraph. JSON output is unchanged.

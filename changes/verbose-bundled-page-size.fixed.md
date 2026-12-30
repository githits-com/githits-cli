---
"githits": patch
"@githits/mcp": patch
---

- **Verbose reports with many bundled findings load faster** - `githits pkg vulns --verbose` and MCP `pkg_vulns` with `verbose=true` now load up to 100 bundled findings per request instead of 35. `githits pkg vulns pypi:opencv-python@5.1.0.95 --verbose` now takes about 11 seconds instead of 22. The report itself is unchanged.

---
"githits": patch
"@githits/mcp": patch
---

- **Upgrade review targets** - When one bundled upgrade candidate fixes advisories and passes the package and platform checks, `githits pkg vulns` and `pkg_vulns` can fill its version into the upgrade-review command. The report still shows how many advisories it fixes.

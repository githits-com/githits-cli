---
"githits": patch
"@githits/mcp": patch
---

- **Bundled files listed once in verbose reports** - Verbose `pkg vulns` and `pkg_vulns` text no longer repeats the files of a bundled library when a second group of its advisories, such as those that need an optional feature, matches the same files through other publishers. That group now says `(listed above; matched from CVE List, OSV)`. Groups that match different files still list their own.

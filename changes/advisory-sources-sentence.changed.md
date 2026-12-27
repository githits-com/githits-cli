---
"githits": patch
"@githits/mcp": patch
---

- **Advisory sources in plain words** - `githits pkg vulns`, `githits pkg info` and their MCP tools now say in a sentence which advisory sources were checked, for example `Advisory sources: records found in OSV; no records in CVE List; not checked: GitHub project advisories (project not tracked) and OSV repository data.` This replaces a line of labels such as `Records: OSV registry | Empty: CVE | Not checked: GitHub project (untracked), OSV repo`. `--verbose` output (MCP `verbose=true`) uses the same names and adds when each source was last updated, one source per line. JSON is unchanged.

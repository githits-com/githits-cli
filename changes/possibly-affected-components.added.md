---
"githits": minor
"@githits/mcp": minor
---

- **Bundled libraries that are possibly affected** - `githits pkg vulns` and MCP `pkg_vulns`, including batches, now show the advisories whose published version ranges include a bundled library's version when GitHits could not confirm that the shipped code is affected. They have their own section, `Possibly affected bundled components`, below the affected ones and in the same layout: each library, version and platform with its advisory and severity counts, for example `libxml2 2.12.9: 3 advisories, 1 medium, 2 low (highest 5.6)`. Until now these were only part of the number GitHits could not determine; that number now covers the remaining advisories. When no advisory is confirmed, the first lines say how many possibly affect bundled libraries. A severity filter does not apply to this section, and its rows then say `of any severity`. `--verbose` (MCP `verbose=true`) adds every advisory ID, most severe first, and the reason for each. JSON adds `versionMatchedAdvisoryIds`, `versionMatchedAdvisoryCount` and `versionMatchedSeveritySummary` to each `componentCoverage` row.

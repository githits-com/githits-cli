---
"githits": minor
"@githits/mcp": none
---

- **BREAKING: advisory lookup JSON** - `githits vulns --json` resolves publisher evidence through `advisoryResult`. Matching project originals move from `githubProjectRecords` into `advisoryResult.advisory.publications.entries`; unmatched or differing observations remain in the former field, so consumers must read both. Folded summaries and withdrawal dates belong to their publication. Verbose publications may use `detailsRef: "advisory"` instead of repeating OSV detail; follow that reference to the existing full source record. An absent publication inventory was not fetched or is referenced, while `[]` means fetched with none reported. Use `results[].status` for overall success: an independent OSV miss or ambiguity can accompany a successful publisher lookup and exit 0. Text now uses bounded source previews; `--verbose --json` retains complete returned evidence. Package evidence, source indexes and earlier-page retention remain intact. This is a pre-1.0 breaking minor change.

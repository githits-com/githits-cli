---
"githits": patch
"@githits/mcp": patch
---

- **Advisory-linked changes in package source** - Verbose vulnerability checks and upgrade reviews show when the source a package version was built from contains a commit, merged pull request or cherry-pick that an advisory links, for example `npm tar 7.5.1 source (commit 64728e88) contains commit 5330eb04, which the advisory marks as a patch`. A linked patch is not proof of a fix: when the version still matches the advisory, the output says so. Verbose output also lists checks that are still running or need a manual step, under the finding they belong to. Compact output shows a linked change only when the finding's assessment is unknown. JSON output carries the full evidence. Upgrade reviews report evidence separately for the current and target versions.

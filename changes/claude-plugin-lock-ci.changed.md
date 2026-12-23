---
"githits": none
"@githits/mcp": none
---

- **Claude plugin lock check in CI** - Every CI run checks the Claude plugin's lockfile: against npm's published release when the version is out, otherwise against the tarball the release will publish. A stale lock fails the run with the correct lock attached and the commands to apply it, so release preparation no longer dispatches a separate lock workflow.

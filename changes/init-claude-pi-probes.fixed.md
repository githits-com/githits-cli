---
"githits": patch
"@githits/mcp": none
---

- **Guided setup for unreadable settings** - When GitHits cannot check a tool or read its settings, guided setup shows how to recover and leaves the tool unchecked. Selecting it explicitly or using `--yes` still reports that tool's failure. Setup recognizes comments and disabled servers in Claude Code user settings. Pi user setup checks user packages only. If Pi cannot read the relevant settings, setup no longer recommends installing an adapter that may already be present.

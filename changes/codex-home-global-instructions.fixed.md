---
"githits": patch
"@githits/mcp": none
---

- **Codex global instructions under `CODEX_HOME`** - `githits init` and
  `githits uninstall` now write, repair, and remove Codex CLI user-level
  `AGENTS.md` instructions under `CODEX_HOME` (including relative paths) when
  set, matching Codex `config.toml` resolution while leaving shared skills and
  project-level paths unchanged.

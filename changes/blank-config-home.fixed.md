---
"githits": patch
"@githits/mcp": none
---

- **Config and sign-in files** - Empty or whitespace-only `XDG_CONFIG_HOME` and `APPDATA` now use the default per-user directory. If you used file storage with a blank override, check previous working directories for misplaced GitHits credentials under `githits/auth`. Remove those files manually, as logout no longer finds them. You may need to run `githits login` again.

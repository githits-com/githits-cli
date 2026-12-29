---
"githits": patch
"@githits/mcp": none
---

- **Shorter paths when your home folder is a link** - `githits init` and `githits init uninstall` now show files in your home folder as `~/...` when that folder is itself a symbolic link. Messages about links that uninstall keeps, tools that share a config file and links to missing files showed the full resolved path instead.

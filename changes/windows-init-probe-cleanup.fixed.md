---
"githits": patch
"@githits/mcp": none
---

- **Windows setup** - When a host check times out or is cancelled, `githits init` now stops child processes launched by Windows command shims so they do not hold setup directories open or delay exit.

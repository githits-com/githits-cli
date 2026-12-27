---
"githits": patch
"@githits/mcp": none
---

- **VS Code discovery** - Setup recognizes VS Code and Insiders desktop launchers before first use. In WSL, setup only checks existing Linux profiles to avoid installing VS Code Server. Setup and removal follow the editor data directory, including `VSCODE_APPDATA`, portable mode and Linux `XDG_CONFIG_HOME`.

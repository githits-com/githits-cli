---
"githits": patch
"@githits/mcp": none
---

- **Pinned CLI in the Claude plugin** - The Claude Code plugin's CLI skills run the GitHits CLI at the plugin's own version (`npx -y githits@<version>`) instead of the latest release. The plugin ships a lockfile, so Claude Code installs that exact CLI and its dependencies, with install scripts disabled, when the plugin is installed or updated. Other agents' skills are unchanged.

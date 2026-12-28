# GitHits for Claude

GitHits connects Claude to public open-source code, documentation, package
metadata, vulnerabilities, changelogs, and implementation examples. The plugin
includes four skills for MCP research, CLI code and package research, and setup.

Install in Claude Code:

    /plugin install githits --marketplace githits-com/githits-cli

The connector uses the hosted MCP server at https://mcp.githits.com. Sign in to
GitHits when prompted. Research requests send public repository or package
targets and search queries to GitHits; do not send private code or credentials.
Some research tools consume credits and save results or research threads.

The CLI skills require shell access and Node.js. They run the GitHits CLI pinned
to version 0.49.0 (`npx -y githits@0.49.0`). When Claude Code installs or
updates this plugin, it installs githits 0.49.0 and its 54 locked
dependencies from the npm registry (registry.npmjs.org), with install scripts
disabled. The onboarding skill configures other coding tools only after you
approve the tools and changes it names.

Documentation: https://docs.githits.com
Privacy policy: https://githits.com/legal/privacy-policy/

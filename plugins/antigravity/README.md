# GitHits

GitHits connects Antigravity to public open-source code, documentation and
package data. Agents read the exact source and docs of the libraries you use,
and check package versions, vulnerabilities, changelogs, dependencies and
upgrades before they answer or change code.

## What's included

- **MCP server**: the hosted GitHits server (https://mcp.githits.com). Its tools
  search, list and read public repositories, packages and documentation sites,
  answer research questions, find examples across projects, and review packages
  and upgrades.
- **Skills**: `githits-mcp` routes questions to the right GitHits tool.
  `githits-code` and `githits-package` cover the same work through the
  GitHits CLI when it is installed. `githits-onboarding` helps install the CLI
  and connect other coding tools when you ask for it.

## Sign in

Antigravity opens a browser sign-in for GitHits when the plugin's
`githits_githits` MCP server first connects.

## Examples

- "How does Express match routes with trailing slashes? Show me the source."
- "Review the upgrade from zod 4.3.6 to 4.4.3."
- "Which known vulnerabilities affect lodash 4.17.20?"

## Data and privacy

Requests send public repository or package names and your search terms to
GitHits. Do not send private code, local paths or credentials. Some research
tools use credits and save results or research threads to your account.

Documentation: https://docs.githits.com
Privacy policy: https://githits.com/legal/privacy-policy/
Terms of service: https://githits.com/legal/terms-of-service/
Support: https://githits.com/support/

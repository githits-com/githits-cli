---
"githits": patch
"@githits/mcp": patch
---

- **Next step for an unsupported repository host** - When GitHits does not
  support a repository's host, `list`, `read`, `grep`, `search` and
  `code diff` keep the reason and suggest a public mirror on a supported host,
  or contacting support@githits.com to request the host, instead of asking you
  to correct the request. A malformed repository URL, including one without a
  repository path, still asks you to check the repository's HTTPS clone URL.

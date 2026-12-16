---
"githits": patch
"@githits/mcp": none
---

- **Logout reports incomplete cleanup** - If GitHits cannot clear the active
  keychain or a local sign-in file, it now exits with an error and explains
  how to finish signing out. It still tries every storage location.

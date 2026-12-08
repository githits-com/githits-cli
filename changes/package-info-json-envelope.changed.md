---
"githits": minor
"@githits/mcp": minor
---

- **Breaking package info JSON change** - Both single-target and batch calls return an ordered `results` array. Read `results[0].info` for the previous flat single-target overview. Lookup failures now occupy their target's result entry. Batch text shows the registry latest and reports specific advisory coverage gaps.

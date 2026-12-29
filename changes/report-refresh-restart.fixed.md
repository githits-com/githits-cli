---
"githits": patch
"@githits/mcp": patch
---

- **Long reports survive a sign-in renewal** - When your sign-in expires while a long vulnerability report or changelog is loading, only the refused request is repeated. Previously the whole report started again, and it failed if the sign-in expired a second time. Checks of several packages at once now renew the sign-in too, instead of marking their longer advisory lists incomplete.

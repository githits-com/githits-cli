# Unreleased Changelog Fragments

Normal pull requests record each notable user-, agent-, operator-, or
public-API-visible change in a new file instead of editing `CHANGELOG.md`. Use:

```text
changes/<pr-number-or-unique-slug>.<category>.md
```

Valid categories are `added`, `changed`, `deprecated`, `removed`, `fixed`, and
`security`. Use a lowercase, hyphenated unique name and this exact structure:

```markdown
---
"githits": patch
"@githits/mcp": none
---

- **Short title** - Describe the user-visible behavior and any migration or
  compatibility impact.
```

Each public artifact must have an explicit `none`, `patch`, `minor`, or `major`
impact. Add future independently versioned public artifacts to every fragment.
Keep the body to one concise Markdown bullet.

The body is the public release note. Release preparation copies it into
`CHANGELOG.md`, so it must be correct and finished when the pull request merges:

- Say what changes for someone using the CLI, MCP tools or package, in plain
  words. Read each sentence without the pull request open. Rewrite it if it only
  makes sense to the author.
- Leave out internal service names, backend schemas and deployment order. If a
  change needs a backend that production does not have yet, hold the merge.
- Keep every pending fragment true. Before merging, search `changes/` for the
  commands, tools and messages you changed. If your change makes another pending
  fragment wrong, correct that fragment in the same pull request. Otherwise leave
  other fragments alone.

If you find a problem in a fragment later, fix it in a pull request. Do not save
it as a note for whoever prepares the release.

A pull request that fully reverts an unreleased change removes that change's
fragment instead of adding a release note for behavior that will not ship.

A release PR verifies the fragments against the complete tag-to-HEAD ranges and
computes the highest bump per artifact. A fragment with non-`none` impact on
multiple artifacts must be released for all of them together; never consume it
partially. Group entries by category into each affected artifact's versioned
`CHANGELOG.md` section and delete only the consumed fragments. Leave fragments
unrelated to that release untouched. Include all-`none` repository and
release-operation entries in the next `githits` release except for native-only
entries.

Keep native-only fragments pending until the native GitHits client ships
through npm. Mark both npm packages `none` and label native-only PRs
`skip-changelog` to exclude them from GitHub's generated npm release notes.
For shared changes, describe the behavior the affected npm packages ship.

Release preparation is complete once the release PR is open and its
preparation fixes, such as the CI-attached Claude plugin lock, are pushed. A
request to audit, prepare, create, cut, or release a version does not authorize
merging or enabling auto-merge. Merge requires separate, explicit human approval given
after the release PR exists and identifying that PR; earlier release requests
do not count as merge approval.

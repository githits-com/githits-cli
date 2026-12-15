# GitHits Code And Docs CLI Reference

Package target syntax requires an explicit registry: `registry:name@version`, for example `npm:express@5.2.1`; omit `@version` for the latest release. `cargo:` is accepted as an alias for `crates:`. Package targets scope to the package subpath, including within monorepos. Swift package targets use `swift:github.com/<owner>/<repo>` and Zig package targets use `zig:gh/<owner>/<repo>`. Use public repository targets for full repositories or sibling packages. Repository compact targets use `github:org/repo@ref`, `codeberg:owner/repo@ref`, `gitlab:group/subgroup/project@ref`, `github.com/org/repo@ref`, or `https://github.com/org/repo@ref`; omit `@ref` for the backend default branch. Exact standalone documentation sites use `site:<host[/path]>`. Replay the returned `target` unchanged; `canonicalKey` identifies a candidate and may not be a usable address. `code` commands also support `--repo-url <url>` with optional `--git-ref <ref>`.

## Launchpad Git

Use `launchpad:` or case-insensitive `lp:` with these repository paths:

| Repository | Target |
| --- | --- |
| Project default | `lp:project` |
| Distribution-source default | `lp:distro/+source/source` |
| Owner/project default | `lp:~owner/project` |
| Owner/distribution-source default | `lp:~owner/distro/+source/source` |
| Personal | `launchpad:~owner/+git/repo` |
| Project | `launchpad:~owner/project/+git/repo` |
| Distribution source | `launchpad:~owner/distro/+source/source/+git/repo` |

Append `@ref` to select a branch, tag or commit. HTTPS URLs on
`code.launchpad.net` and `git.launchpad.net` accept the same paths. Git transport
on `git.launchpad.net` accepts complete owner-qualified paths only. Bazaar is
unsupported. Mutable defaults resolve through the backend; the CLI does not
look up or guess owners. Reuse returned targets, commit refs, paths and read actions unchanged.

```bash
githits list lp:beautifulsoup
githits search func_file_conv --in lp:ubuntu/+source/hello --source code
```

Raw-diff availability belongs to the backend. Unequal Launchpad comparisons
currently return nonretryable `RAW_DIFF_UNAVAILABLE`; equal-commit comparisons
return an empty inventory. Do not infer compatibility from either outcome.

## Kernel.org HTTPS targets

Use the exact origin, for example `https://git.kernel.org/pub/scm/git/git.git@v2.48.0`.
Keep path case and the final `.git` even for a project named `Foo.git`
(its origin ends in `Foo.git.git`). Omit `@ref` for the default branch.
Reuse the returned HTTPS target and commit for reads. The `kernel_org:`
repository key is internal. Explicit ports, trailing slashes, cgit views,
queries and fragments are invalid.

## Googlesource HTTPS targets

Use full HTTPS project URLs, such as `https://go.googlesource.com/time@v0.16.0`; there is no `googlesource:` shorthand. All explicit ports, including `:443`, are rejected. Hosts normalize to lowercase while project paths preserve case; one terminal `.git` and trailing slash are removed. Public `-review` hosts retain their own identity and are never rewritten to another host. Append `@ref` for branches, tags or commits and reuse emitted HTTPS targets and exact commit pointers unchanged. Gitiles web routes, queries, fragments and non-HTTPS transports are unsupported. Replay the returned target, not `canonicalKey`; use `--selector` for symbols.

## Source Diff

`githits code diff <unversioned-target> <from>..<to>` compares exact package
versions or repository refs. Alternatively, use `--repo-url <url>` followed by
the range. No experimental setting is required. Both forms compare the full
repository; package addressing resolves versions and commits without discovering
or filtering to a package subpath. Unlike indexed navigation, diff does not
require the source index to be ready.

Default output is a bounded patch. Choose exactly one of `--patch`, `--stat`,
`--name-only`, or `--name-status`. Pass one optional repository-relative glob
after `--`, for example `-- 'packages/router/**'`, when the relevant path is
known. Globs support `*`, `?`, and whole-component `**`, without brace
expansion, character classes, or Git pathspec magic. For several diff paths,
use one shared glob or separate calls.

`--max-files` accepts 1-300 for every view; `--max-patch-bytes` accepts
1024-2097152 for patch output only. `--verbose` adds identity and scope
diagnostics. `--json` retains exact resolutions, scope, completeness, and
returned patch content. Plain patch output exits 1 and suppresses stdout when
incomplete or unprojectable evidence makes it unsafe to apply; explicit bounds
permit their respective truncation only. Use name/stat views or JSON to inspect
partial evidence. JSON cannot restore content omitted by the backend.

Preserve the requested endpoints. If resolution fails, report the error and
returned alternatives without silently substituting a version or ref. Report
repository scope and coverage limits; capped or sibling-only results do not
prove a package is unchanged. A source diff does not establish compatibility.
Use the `githits-package` skill for upgrade/advisory assessment.

`githits code diff` maps to MCP `code_diff`; MCP defaults to name-status rather
than patch output. Hosted availability follows adoption and deployment of the
released MCP package.

## Search

`githits search "<query>" --in <target>` searches indexed dependency code, docs, symbols, and exact standalone documentation sites. Repeat `--in` for multiple targets. Use `--source code`, `--source docs`, or `--source symbol` to force a source; omit it for auto-routing. For a standalone site, pass `--source docs --in site:<host[/path]>`.

Search text shows producer-proven matched source and structural documentation previews. Path-only matches render as compact file headers; they do not prove a source-content match. Follow the emitted read locator when source context is needed. JSON carries indexed-field provenance, matched source, semantic context, and documentation previews; retired summary, summary-highlight, content-safety, and compatibility focused-source fields are absent.

Useful filters: `--kind`, `--category`, `--path-prefix`, `--intent`, `--public`, `--name`, `--lang`, `--limit`, `--offset`, `--wait`, `--no-allow-partial`, `--json`.

Search returns partial results by default so ready sources contribute while others prepare. Use `--no-allow-partial` to request atomic results; MCP uses `allow_partial_results: false`. Follow the displayed Source and Preparing rows for served snapshots and active work. Known commit dates are independent provenance, not freshness or remaining-time guarantees.

`--path-prefix` filters code results only. Omit it for `--source docs`, `--source symbol`, and standalone site searches. Use it with `--source code` on a package/repository, or with automatic source selection that includes a package/repository.

Use returned hits for ordinary lookup now when they are sufficient, or read a linked file using its emitted target and range. If updated results matter and search returns a `searchRef`, continue with `githits search-status <searchRef> [--wait <ms>]` only when the output explicitly supplies that active follow-up (`PENDING`, `INDEXING`, or `SEARCHING`). Use the wait in the rendered continuation; `--wait <ms>` accepts an integer from 0 to 210000 (default 30000) for search and search-status. Replace former `--wait 30` or `--wait 30s` with `--wait 30000` for 30 seconds; seconds suffixes are no longer accepted. Completed references are stored; terminal `DEFERRED`, `TIMEOUT`, or `FAILED` progress, and unrecognized statuses, do not advance: keep any disclosed evidence, do not poll the same reference, and follow the rendered new-search action.

Stale or provisional evidence remains queryable while refresh or indexing
continues. Treat the displayed served target as exact provenance and follow a
`searchRef` only when the output renders the continuation.

If discovery returns no useful hits, follow its rendered pivots instead of
repeating it unchanged. Once the query is an exact identifier or string, use
`githits grep` and then read the focused match; symbol discovery may not include
re-exports or generated aliases.

If a missing or ambiguous site returns suggested site targets, retry one of those exact labels explicitly. They are advisory, not aliases, and GitHits does not select or retry one automatically. A truncation notice means more valid candidates were omitted.

## List

`githits list <target> [paths...]` browses one package source tree, repository snapshot, or explicit `site:<host[/path]>` inventory. Package/repository inventories include local documentation files; hosted documentation requires a site target. Quote glob selectors so the shell does not expand them. Add `--recursive` to traverse matched directories.

Useful flags: repeatable `--file-type`, `--language`, `--intent`, `--limit` (1-500), `--after`, `--wait` (milliseconds, 0-210000; default 30000), `--silent`, `--json`. Text lists paths with direct read guidance; `--silent` emits paths only. JSON retains read/browse actions, lifecycle metadata, and `nextCursor`. Continue by replaying the same selection with the returned opaque cursor. Prefer exact emitted read actions to reconstructed locators.

When package scope is unavailable, use the offered pinned repository-root
retry if broader scope is appropriate. Its paths are relative to that root.

`--file-type` selects classifications such as `source` or `doc`, never language names; use `--language javascript` for JavaScript; select file extensions with a quoted path glob such as `'lib/**/*.js'`. File-type and language names are case-insensitive, so `--language JavaScript` and `--language javascript` select the same source language.

Site list paths resolve within the required `site:<host[/scope]>` target. One leading `/` is accepted and stays within that scope; `/` alone selects its root. Omitted or empty list paths also select the root. In text output, a site path without a trailing `/` is a page even when its source URL ended in `/`; directory paths retain their trailing `/`. Literal paths and quoted globs operate only under the supplied target.

`githits read <site-target> <target-relative-page-path>` reuses an ordinary PAGE path with its supplied target; `/` reads the site's landing page. Preserve emitted read/browse action values exactly. Explicit backend actions remain authoritative for exceptional URL/query/encoding identities; do not reconstruct those locators from display paths.

For example, a scoped inventory emits `agents/` and the page below relative to `site:reference.langchain.com/python/langchain`; do not repeat `python/langchain` in the path:

```bash
githits list site:reference.langchain.com/python/langchain agents/
githits list site:reference.langchain.com/python/langchain 'agents/*/*'
githits read site:reference.langchain.com/python/langchain agents/_subagent_transformer/AsyncSubagentRunStream
# A deeper target changes the path base: factory/ is relative to agents.
githits list site:reference.langchain.com/python/langchain/agents factory/
```

## Legacy Code Files

`githits code files <spec> [path-prefix]` retains its existing behavior for compatibility; prefer `githits list` for new CLI inventory calls.

Useful filters: `--path`, repeatable `--glob`, repeatable `--ext`, repeatable `--file-type`, repeatable `--language`, repeatable `--file-intent`, repeatable `--exclude-intent`, `--exclude-docs`, `--exclude-tests`, `--hidden`, `--limit`, `--wait`, `--verbose`, `--json`.

## Code Read

`githits read <target> <path>` reads one exact target-relative file. Use `--lines 10-80`, `--start`, or `--end` for focused windows. You can also append a range to the path, as in `src/index.js:10-80`. For filenames with a numeric colon suffix, use `--literal-path` and pass line bounds separately. `githits code read` remains a compatibility alias.

`githits read '<target>#<symbol>'` or `githits read <target> --selector <name>` reads a known indexed code symbol; add an exact `<path>` to narrow resolution to one file. Use `--selector` for HTTPS repository symbols; a URL fragment without a selector or path selects docs. The backend decides whether a compact repository fragment identifies a code symbol or a documentation heading. Ambiguous, missing, or unsupported snapshots return recovery guidance. For repository addressing, prefer a compact repository target; `githits read --repo-url <url> [--git-ref <ref>] <path>` remains a compatibility path.

## Grep

`githits grep <pattern> <targets...>` finds a known pattern across ordered
package, repository, and `site:` targets. Defaults: RE2 regex, case-sensitive,
zero context, all indexed repository files, and 100 occurrences per page.
Use `-F` for literal text, `-i` to ignore case, and `-A`/`-B`/`-C` for up to
10 context lines. RE2 has no lookaround or backreferences. Content-index regex needs literal text; a single exact-file route accepts anchorless regex. A path selector alone does not guarantee that route.

Scope repository files with repeatable `--path`, `--path-prefix`, or quoted
`--glob` selectors (OR), and `--corpus source|documentation|all`. These filters
do not restrict package-selected hosted docs. File/page headers are read
locators; copy the target and optional path and use `read --lines` for more
context. Counts describe the returned page. Continue only when needed with
`--cursor` and the same ordered targets, pattern/type, filters, case mode, context counts, and match limit. To change them, omit the cursor and start a new request.
`--limit` is a global page cap (1-1000), and `--wait` is a first-page
preparation wait in milliseconds (0-210000; default 30000). Cursor
continuation never waits; explicit `--wait 0` skips first-page preparation.

When no matches are found, change the pattern, broaden the file scope, or use
`search` for topic discovery; do not repeat the same call.

### Legacy code grep

`githits code grep` searches one package/repository's files with its own
options; it does not include hosted docs.

`githits code grep <spec> <pattern> [path-prefix]` runs deterministic text grep. Use `--regex` for RE2 regex, `--case-sensitive`, `-C`, `-A`, `-B`, `--path`, repeatable `--glob`, repeatable `--ext`, `--exclude-docs`, `--exclude-tests`, `--limit`, `--per-file-limit`, `--cursor`, `--symbol-field`, `--wait`, `--verbose`, `--json`.

## Docs

`githits docs list <spec>` remains the legacy mixed package documentation-page browser. Prefer `githits list site:<host[/path]>` for hosted inventories or a package/repository `list` target for local documentation files. Neither listing command is topic search.

For `githits read <target>`, use the search snippet when sufficient; otherwise read the page target in its header. Use search `--json` when an exact selector or range is required, then replay its `followUp` with every supplied argument unchanged. From `docs list`, pass `docsReadTarget`. Hosted/crawled HTTP(S) targets address mutable current content. A direct HTTP(S) fragment read without explicit bounds returns its heading and full subtree through the next equal-or-higher heading. Use `--selector <heading-id>` for a known logical heading ID without a URL fragment. Repository docs remain snapshot-addressed and keep returned ranges. When composing a direct read, add `--lines` only to intentionally select a current page range; either bound replaces heading selection. Historical `pageId` values remain supported. `githits docs read` remains a compatibility alias. Use `--json` only for required range/source metadata or an exact search follow-up.

For topic search, use `githits search "<topic>" --source docs --in <target>`, then use the displayed page target or its exact JSON `followUp` when needed.

Partial and capped documentation coverage are usable published evidence. Report the disclosed limit, but infer neither indexing progress nor retryability from coverage; follow only `searchRef` and the evidence notice.

## Command Name Mapping

These workflow mappings do not promise one-to-one flag compatibility. Use each
MCP tool with its own schema and documented capabilities.

- `githits example` maps to MCP `get_example`.
- `githits research` maps to MCP `research`; `--thread` maps to `thread_id` and `--source-format url` to `source_format:"url"`.
- `githits search` maps to MCP `search`.
- `githits search-status` maps to MCP `search_status`.
- `githits code files` is a legacy CLI browser; use MCP `list` for package or repository inventories.
- `githits list` maps to MCP `list` with the same target, path selection, and opaque cursor.
- `githits grep` maps to MCP `grep` with the same ordered targets and matching controls.
- `githits code grep` has no exact MCP alias; use MCP `grep` with its own schema and mixed-source capabilities.
- `githits read <target> <path>` maps to MCP `read` with `target` and `path`.
- `githits read <target> --selector <name>` maps to MCP `read` with `target` and `selector`, optionally with `path` for code.
- `githits read '<target>#<symbol>'` maps to MCP `read` with the fragment in `target`, optionally with `path` for code.
- `githits docs list` is a legacy mixed package-page browser. In MCP, use `search` to discover hosted pages, then `list` with an emitted `site:` target to browse that site.
- `githits read <docs-target>` maps to MCP `read` with `target` alone.
- `githits read <site-target> <target-relative-page-path>` maps to MCP `read` with `target` and `path`.

Direct repository targets accept approved full HTTPS URLs on github.com, codeberg.org, gitlab.com, code.launchpad.net, git.launchpad.net, git.kernel.org, and public *.googlesource.com hosts. Codeberg requires exactly owner/repo; GitLab allows nested namespaces. Only GitHub supports host shorthand and HTTP compatibility. Never infer a provider from bare owner/repo. Repository refs use an @ suffix and may themselves contain / and @; # is reserved for semantic fragments. Empty refs and mixed suffixes are invalid. Credentials, queries, provider web subpaths, and unsupported/self-hosted hosts are rejected. Package targets keep registry-native coordinates, including `zig:cb/owner/repo` and `swift:gitlab.com/group/project`.

GitLab web paths with `/-/` or reserved routes such as `tree`, `blob`, and `raw` are rejected. Unreserved names such as `issues` can be repository path components; without a web-route marker, the client treats the complete nested path as repository identity.

## Direct navigation

For line reads, omit `--lines` unless the range is known for that exact file and version. Never borrow another file's line numbers.

### read

Read known symbols directly with `--selector`. Include only a known declaration file. Follow helpers/re-exports when their behavior matters; reuse definitions. After failed resolution, read a returned range or literal-grep the exact identifier. Bounds do not disambiguate symbols.

Use `--lines N` for one line or `N-M` for a range. Cover the needed declaration/section rather than repeatedly extending small windows. Hosted docs are mutable; repository docs address snapshots. Preserve docs locators; explicit bounds override heading selection. Use list for directories.

### search

Discover unknown code/docs locations. Read known symbols directly. Keep queries focused on missing information, without redundant target/version terms. Use sufficient results directly; read omitted deciding code before relying on it. Follow returned read actions. Use active `search-status` continuations only when remaining results matter; do not repeat search to poll.

### grep

Use `-F` for exact identifiers/text. Defaults are RE2 regex, case-sensitive, zero context. Alternation is `|`; `\|` matches a pipe. Lookaround/backreferences are unsupported. Content-index regex needs literal text; a single exact-file route accepts anchorless regex. A path selector alone does not guarantee that route.

Use `githits read <target> --selector <name>` for known definitions; grep for occurrences or unresolved definitions. Pass paths with `--path-prefix`; extra positional operands are targets. Context flags accept nonnegative safe integers; values above 10 are capped per side. Use read for larger sections. `--limit` is a global page cap. Use `--` before leading-dash patterns.

### list

Browse names and structure. Skip listing when a usable path/symbol is known. Restrict recursion and pagination to needed paths. Reuse returned target-relative locations.

### resolve

Resolve unclear names; use canonical targets directly. Narrow with known `--registry`, `--query`, `--prefer-kind`, or `--intent-hint`. Do not send private project details. Follow returned confidence, malicious-content, and ambiguity rules; never choose by popularity alone.

### research

Ask a focused question about missing information. Sources are included. Use direct reads/package commands when sufficient. Supply a package/repository target or omit it for identification; docs sites are unsupported.

Use `--thread` for a new follow-up question and state scope changes. Cite returned sources; open them for missing details, contradictions, or required source inspection. Respect retry delays and daily resets. After failure, use a direct lookup for a specific gap.

For Example and Research, omit optional language or target values when
unknown. If a submission may have succeeded, do not retry automatically.
The CLI cannot retrieve saved answers. For Example, ask the user to check
Agent sessions in the GitHits web app. Examples can take 5-10 minutes to
appear. For Research, a run ID cannot retrieve the answer. Include any run
and thread IDs when contacting support@githits.com. For either tool, ask
for approval before retrying because a second submission can spend credits
twice.

## Invocation and authentication

Run `githits`. If unavailable, explain that `npx -y githits@latest` downloads and executes the CLI, and use it only when authorized. Check the CLI version only for a compatibility problem. Never expose credentials. Login needs sign-in authorization; `--no-browser` requires a user able to complete the URL flow. Do not start OAuth in CI or evaluations; report missing credentials.

With a PowerShell `.cmd` shim, invoke it explicitly: `githits.cmd --% grep "foo|bar" npm:express`. After `--%`, use double quotes and one command per line. The `.ps1` shim needs no workaround.

For `REAUTH_REQUIRED`, show the supplied URL and wait; do not loop or run login. For `TERMS_ACCEPTANCE_REQUIRED`, obtain explicit acceptance authorization and retry once after acceptance.

## Target and evidence details

Package reads accept exact published versions or numeric prefixes: `npm:express@5` selects the newest eligible stable 5.x.y; `crates:tokio@1.43` selects 1.43.x. Prefixes match components in every ecosystem. Do not pass ranges (`^`, `~`, comparisons, unions, intervals); use `from..to` for release comparisons. Do not invent tags. Reuse canonical targets without resolution. Never choose ambiguous identity by popularity alone or treat CLEAR as vulnerability-free.

Reuse definitions and metadata. When only imports or package declarations are missing, read the missing header rather than the body again. Explicit imports establish full names; call sites alone do not establish implementation. Keep versions and execution paths distinct and attribute behavior to the source's function. Example projects do not establish another version's contract.

Current hosted docs do not establish historical behavior. For docs, reuse returned heading IDs. If a heading is missing, read its page without selector/fragment; if the page is missing, discover an indexed page. Apply filters and limits instead of routinely piping output through `head`; paginate only for needed content. Use space-separated search qualifiers such as `kind:function path:lib/`, without commas.

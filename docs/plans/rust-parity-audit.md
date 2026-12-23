# Rust parity audit, 2026-12-23

The [conversion plan](rust-conversion.md) tracks fixes and release gates.
This audit compares the built TypeScript CLI and its local MCP server with
the Rust release executable at `bb4e1eb7` on Windows x64. Both builds use
version 0.48.0. The comparison baseline includes changes since the npm tag.

## What was measured

The live sample used the public services, redirected streams, no color
and disabled update and skill checks. Each
comparison used identical user inputs on the two implementations of one
surface. CLI calls started a new process. MCP calls reused stdio sessions.
The [smoke runner](../../scripts/cli-smoke.ts) supplied reference cases.
Additional paired probes below ran separately so one mismatch could not
hide later differences.

| Surface | Paired cases | Both succeeded | Same JSON | Same text |
| --- | ---: | ---: | ---: | ---: |
| CLI | 55 | 44 | 35 | 48 |
| Local MCP | 54 | 45 | 35 | 51 |

Each case contributes one comparison per format. The last two columns
include matching errors. The comparison checked CLI exit status and both
output channels, or MCP `isError` and returned text. It ignored outer
whitespace and JSON object key order, preserved array order and compared
numbers exactly. Extra fields, wrapped lines and rounding counted as differences.
These counts measure the cases below. They give no estimate of the
percentage of the rewrite complete. Live results can change with the data.

### Reproducing the comparisons

Build both hosts at the same revision. For example, these Windows commands
compare the MCP contract and exercise the local example fixture, then
reproduce the live upgrade report difference with an existing login.

```powershell
bun run build
cargo build --locked --workspace --release
bun run smoke:cli --case get_example --mode unauthenticated --cli-bin target/release/githits.exe --compare-cli-entry dist/cli.js
node dist/cli.js pkg upgrade-review npm:express@5.0.0 --to 5.2.1 --no-transitive-security --verbose --json
target/release/githits.exe pkg upgrade-review npm:express@5.0.0 --to 5.2.1 --no-transitive-security --verbose --json
```

For the local MCP equivalent, start each executable with `mcp start` and
call `pkg_upgrade_review` with these arguments.

```json
{
  "target": "npm:express@5.0.0..5.2.1",
  "skip_transitive_security": true,
  "verbose": true,
  "format": "json"
}
```

## Live cases and findings

Unless specified, each row covers both CLI and MCP in text and JSON.
`express` below means `npm:express@5.2.1`, `missing` means
`npm:express@9999.0.0`, and `lodash` means `npm:lodash@4.17.20`.

| Tool | Cases | Observed result |
| --- | --- | --- |
| `pkg_info` | express compact and verbose, verbose batch [express, `cargo:serde@1.0.228`, express], `packagist:monolog/monolog@v3.8.1` | Matching text, order, duplicate and publisher evidence. The verbose batch had null repository evidence and empty artifact lists. Rust adds `licenseInfo.explanation` in JSON. Both accept the Packagist tag. |
| `pkg_deps` | express default and issues with details, same Packagist tag | Express matched. TypeScript rejects the tag as `INVALID_ARGUMENT`. Rust resolves 3.8.1. |
| `pkg_changelog` | `npm:express@4.20.0`, verbose `npm:express@4.19.2..4.20.0`, express with limit 1 in compact and verbose modes | Exact and range output matched. Both reject a limit on a single release. |
| `pkg_upgrade_review` | Express 5.0.0 to 5.2.1 compact and verbose, batch with Lodash 4.17.20 to 4.17.21, MCP-only single-item batch. All skip transitive security. | Text and compact JSON matched. Verbose TypeScript returned four `changelog.sampledEntries` absent in Rust. |
| `pkg_vulns` | Nine cases detailed below | This is the largest observed information loss. |
| `vulns` (CLI only) | `GHSA-3ppc-4f35-3m26 CVE-2026-26996 CVE-2099-9999999` compact and verbose | The GitHub project record and alias matched. Both preserve order and exit 1. Rust omits `advisoryResult.status = NOT_FOUND` on the unknown ID and changes the hint and text. |
| `resolve_target` | `express` compact and verbose | Same text, order and targets. One score was 0.9199999999999999 in TypeScript and 0.92 in Rust, within the runner's rounding tolerance. |
| `read` | express `package.json` lines 1–5, symbol `createApplication`, `lib/application.js` default span and lines 151–300, `site:expressjs.com` path `en/resources` lines 1–5, missing `package.json` | Matching JSON, including the 150-line continuation hint. Only the CLI missing-version error wrapped differently. |
| `list` | express `package.json` limit 1, root limit 2 and next cursor, `site:expressjs.com` path `en/resources/` limit 2, missing | Pages and replay matched. Both return `NOT_FOUND` for missing. Rust supplies `details.apiCode = LIST_TARGET_NOT_FOUND` in place of `details.graphqlCode = NOT_FOUND`. CLI wrapping differs. |
| `grep` | `express` in express `package.json` limit 1, cursor replay, same pattern in missing without path restriction | All matched, including missing-version evidence. |
| `search` | `router` in express code, limit 2 at offsets 0 and 2, then missing with automatic source selection | Both matched. Empty available refs in this sample cannot verify recovery of previously populated refs. |
| `search_status` | `smoke-invalid-search-ref` with wait 0 | Matching `NOT_FOUND` and recovery. No active search was available to poll. |
| `code_diff` | `npm:express` 4.18.1..4.18.2 inventory and patch, plus eight repository cases below. Max files 1. | Package results matched. One transient repository timeout is included in the MCP JSON differences. |

### Repository diffs

Name-only `HEAD..HEAD` resolved all three hosts. Additional cases used
the following refs.

- `https://git.kernel.org/pub/scm/git/git.git` reported 19 changed files
  for `v2.40.0..v2.40.1` on both clients.
- `https://android.googlesource.com/platform/system/core` reported 484
  changed files for `android-13.0.0_r1..android-14.0.0_r1`. Both resolved
  `android-14.0.0_r1..android-14.0.0_r2` to the same commit at both ends.
- `launchpad:launchpad` rejected `HEAD~1..HEAD` on both clients. For
  `production..HEAD`, the first TypeScript MCP JSON call timed out while
  Rust returned `REF_NOT_FOUND`. Repeating the pair returned matching
  errors and available refs. The table counts the first attempt.

### Package vulnerability evidence

| Cases | Differences |
| --- | --- |
| lodash compact, verbose and details, batch [lodash, express], `npm:express@4.17.1` with scope all and severity medium | Rust omits finding `analysis` and `nonAffectingDisagreementCount`, including batch assessments. Verbose and details omit `relationship`, `affectedEntryIndices`, `sourceModifiedNs`, `assessedContentDigest` and `contentDigest`. Rust adds `advisoryUrl`, `sourcePublisher` and `sourceContentChanged` to evidence. Details omitted an empty `related.sourceDetails` array. |
| lodash with disputed scope | TypeScript accepts the filter. Rust rejects it with `INVALID_ARGUMENT` despite the shared MCP schema. |
| `npm:@bufbuild/buf-linux-x64@1.49.0` compact and verbose | Both show candidate comparisons. Rust lacks component `installedVersions`, coverage gap `divergedFixBoundary` and verbose per-advisory `matches`. Verbose text groups files and loses symbol counts and verified fixes for individual advisories. Compact text matched. |
| `npm:express@4.17.1` with transitive checks | Rust omits `calculatedAt`, package `nonAffectingCount`, occurrence `publishedAt`, `modifiedAt` and `affectedRanges`. It adds occurrence publications, a truncation flag, affected package count and extra severity buckets. Text matched. |

## Local checks

- Excluded the planned retirements of `docs`, `code files`, `code read`
  and `code grep`. Native public API routing, certificate stores,
  `ALL_PROXY` fallback and CIDR handling in `NO_PROXY` are documented
  [migration differences](../implementation/config.md#native-proxy-settings).
- Both [built TypeScript smoke suites](../../package.json) passed. Native
  MCP registration and session attribution passed. All twelve non-auth
  `--case` subsets passed with `--mode unauthenticated` and the built
  TypeScript comparison. These subsets vary in scope. Some check only
  native validation and authentication after comparing the MCP contract.
- The unmodified `--case auth` suite passed when run alone after timeouts
  under load. It compared status, token retrieval, refresh locking, MCP
  cancellation and 34 Windows login scenarios using isolated OAuth fixtures.
  Windows skips the two browser launcher cases.
- All 15 tool names, the guide and server instructions matched. The
  descriptor comparison permits a smaller Rust `search.offset` maximum
  of 2,147,483,647. With isolated file storage, each of the 14 tools
  other than `quick_start` returned matching results for empty arguments,
  a valid JSON request without login and that request with an unknown key.
- Compared option names on 35 retained help screens including nested
  Settings commands. The CLI smoke stopped on `resolve --help` because
  Windows prints `Usage: githits.exe resolve`. A diagnostic pass that
  logged failed assertions found only that assertion across 40 invocations.
  The unmodified suite remains a release gate. Rust prints `githits 0.48.0`
  for `--version` where TypeScript prints `0.48.0`. Repeating `--json` or
  `--verbose` on `pkg info` fails before auth only in Rust.
- The example fixture covered Markdown, JSON, quota and uncertain submission.
  Native `example --explain` returns `UNSUPPORTED_OPTION` before generation.
  Research fixtures produced matching request bodies and CLI/MCP text
  and JSON, including a CLI thread follow-up with URL sources. Neither
  operation ran against a paid service.
- A local test server confirmed matching request bodies and output for
  Settings display, show, get, set, clear, terms and acceptance. Doctor
  JSON differences in an isolated home were time, runtime identity,
  executable paths and native certificate settings.
- The optimized Windows wire run passed 136 of 137 CLI tests, all eight
  Doctor tests and the update test. The CLI exception expected a mixed
  `githits/auth` path. Settings wire tests cleared `SystemRoot` and stalled.
  A loopback probe reproduced `NETWORK` without it. All eight Settings tests
  passed in a temporary fixture copy that retained `SystemRoot`. The debug
  run also hit stack overflows. Stalled wire processes were stopped.
  Neither run counts as a passing workspace suite.
- With concurrency limited to five workers, the Windows setup comparison
  passed 115 init cases, 46 staged install scenarios and 45 uninstall
  cases, plus path handling and redirected stdio discovery. An earlier
  concurrent run failed to detect the Gemini stub in TypeScript. All five
  `compare_init_hosts` tests passed with `--ignored --test-threads=1`
  after Claude Code detection and Pi command comparisons failed under load.

## Limits

This audit did not exercise signed upgrades, other operating systems,
the hosted MCP deployment, live paid requests, every registry, all
pagination races or every optional field. The concurrent local runs
are unsuitable for latency comparisons. Repeat the
[candidate checks](rust-conversion.md#candidate-acceptance) on the
release revision.

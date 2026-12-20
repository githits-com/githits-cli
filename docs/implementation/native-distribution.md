# Native distribution checks

The [release procedure](release-process.md#unsigned-native-package-staging)
owns dispatch, staging, version selection and artifact inspection. These
checks define what a candidate must demonstrate before npm cutover.
The rehearsal runs separately from required PR checks. It has read-only
repository access and uses no registry credentials, signing service, tags,
publication or deployment.

## Standalone previews

Follow [Creating a preview](release-process.md#creating-a-preview) for
per-publication approval. The [preview workflow](../../.github/workflows/native-preview.yml)
builds all five targets in the [target table](../../src/cli/native-targets.mjs) with preview identity
set only at compile time for those builds. Check the SHA-256 files, extract
all five archives on their target runners and compare the extracted
`THIRD-PARTY-NOTICES.txt` and `COPYRIGHT-library.html` byte for byte with
the same build-host notices used for npm packages. Verify CLI and MCP versions on
every target and terminal setup on POSIX. Check static linkage on Linux,
PE architecture on Windows, and arm64 architecture and an ad-hoc signature
on macOS. Keep ordinary builds covered
by the [stable update policy](update-check.md#native-cli). Only the separate
publication job may write a prerelease for the dispatched main commit.

Cargo builds the archive executable with the `packaged` profile and normal
dependencies. The CLI and MCP wire tests run against the extracted
executable using `GITHITS_PREVIEW_TEST_BIN`. Their Rust test harness uses
the ordinary test profile without debug symbols. Cargo integration tests
can otherwise replace the executable with a build that includes dev
dependency features.

Publishing previews build without a shared compiler or dependency cache.
Unpublished previews restore Cargo dependencies by runner, target,
toolchain and dependency graph. Only unpublished dispatches from main
save them. The npm rehearsal caches dependencies separately and saves
only when the selected revision is the dispatch's default-branch commit.
Workspace executables are rebuilt on every run. The offline notice
generator reads the locked crate sources and verifies the notices before
either workflow uploads artifacts.

## Candidate artifacts

Use [the target table](../../src/cli/native-targets.mjs) for runners, triples,
npm restrictions and launcher selection. Require macOS arm64 and both x64
and arm64 on Linux and Windows. Check pinned Node and Rust support when
changing a runner. Keep [version derivation](release-process.md#release-preparation)
independent of the MCP package.

- Build each exported candidate with
  `cargo build --locked --profile packaged -p githits --target <triple>`.
  Copy the production executable before running the update policy unit
  tests. These tests and the Linux Secret Service test fixture use the
  ordinary test profile without debug symbols. Preserve Unix execute bits
  in transit. Collect only this run's builds.
  Reject missing, duplicate or unexpected targets and any revision, version
  or digest mismatch before packing.
- For each musl executable reject ELF `INTERP` and `NEEDED` entries. Run the
  same bytes in pinned Alpine and stock Ubuntu without installing libdbus
  or mounting a CA bundle. Check startup, name resolution and loopback API
  access. Exercise [native TLS trust](config.md#native-tls-trust) with empty
  and populated stores and PEM overrides, and run the [Secret Service fixture](rust-workspace.md#native-auth-storage)
  on a private session bus. Both Linux targets must pass.
- [Stage](../../scripts/stage-native-npm.ts) a restricted
  `@githits/cli-<os>-<cpu>` package per executable with `LICENSE`,
  `THIRD-PARTY-NOTICES.txt`, `COPYRIGHT-library.html` and `bin/githits[.exe]`. The build host uses
  the target's locked Cargo dependency tree and local source files to gather
  licenses and attributions, including nested notices. It copies the standard
  library notices from the pinned compiler’s sysroot. The collector checks
  both the executable and notice digests. Verify the notices after unpacking
  each npm tarball. Both Linux packages must include the CDLA-Permissive-2.0
  text for the bundled root certificates and the musl copyright and license.
  Check the musl version in Rust’s `src/ci/docker/scripts/musl.sh` when
  upgrading the toolchain. Pin every optional dependency exactly. Keep the root
  engine range, public version export and types, metadata, skills and assistant
  assets. Exclude the TypeScript command bundle, its runtime dependencies,
  private workspace references and extra bins.
- The [Node launcher](../../src/cli/native-launcher.mjs) resolves relative
  to itself. Never download binaries in install hooks, search PATH for GitHits
  or fall back to TypeScript. Unsupported platforms, omitted optionals and
  version mismatches report errors on stderr. Only recommend the pinned
  TypeScript CLI for platforms where that release has a compatible build.
  Keep the pin in `native-targets.mjs`, the README and the migration note
  aligned. Leave stdout empty for MCP clients.
  Spawn without a shell. Preserve argv including empty strings, Unicode and
  shell punctuation, cwd, lifecycle environment, all streams and child status.

## Packed launch checks

The [rehearsal workflow](../../.github/workflows/native-rehearsal.yml) uses
[launch fixtures](../../scripts/native-npm/verify.ts) outside the checkout.
Isolate home, config, prefix, working directory and caches. Keep global
GitHits off the npx PATH. Serve metadata, integrity hashes and tarballs on
loopback. Disable audit and fail external registry attempts during launch.

1. With fresh caches run `npx --yes githits@latest --version` and
   `npm install --global --prefix <prefix> githits@latest`. Require only
   the root and matching platform downloads. Check the npx cache location,
   executable digest, installed shims including Windows cmd and PowerShell,
   and version import and type resolution from a separate consumer.
2. Move fixture `latest` from TypeScript to native and then to a higher
   TypeScript rollback version. Reuse each cache and prefix. Check both
   entry points at every transition and require rollback without a native
   executable. Apply the [Node matrix and concurrent cold-launch rule](release-process.md#unsigned-native-package-staging).
   Check ephemeral `bunx githits@latest` on Linux x64.
3. Compare direct, global and npx CLI and MCP identities, versions, client
   names, agent headers and [session attribution](config.md#request-session-identifiers).
   Include explicit and invalid overrides, agent markers, shared and distinct
   terminals, Windows Terminal and detached callers. Verify parent fallback
   at each wrapper and reject inherited launcher data from a descendant.
4. Seed both [update records](update-check.md#cache) before timing and
   signal checks. A matching cached deprecation blocks installed use while
   ephemeral launches bypass it. Use the injected registry in release tests
   to distinguish a stale version's deprecation, the compiled version lookup
   and the latest-tag advisory. Keep the shipped registry endpoint fixed.
5. Check redirected JSON, stderr, successful and failing exits, prompts,
   MCP initialization, a tool call, cancellation and EOF. Keep stdout free
   of launcher text. On POSIX send SIGINT directly with piped stdin and
   SIGTERM directly with both piped and terminal stdin. With terminal stdin
   the launcher waits for the child without forwarding SIGINT, even when
   only the launcher PID receives it. Test terminal Ctrl-C through npm.
   Require one delivery per key and no false cancellation of a subsequent
   status check. Test Windows console Ctrl-C where supported. Propagate
   child termination. Observe the child PID when closing stdin and
   terminating the outer npm process.
   Require child shutdown and no surviving listener. Compare process
   statuses with the equivalent TypeScript path. At the POSIX terms prompt
   on both global and npx installs, require SIGINT (shell status 130) for
   Ctrl-C and status zero for decline and Ctrl-D. Reject stack traces and
   any API or accounts request during prompt and shutdown checks.

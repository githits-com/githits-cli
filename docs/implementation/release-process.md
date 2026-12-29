# Release Process

## Public Artifacts

This repository currently releases two independently versioned public npm
artifacts:

- `githits`, whose version also owns the generated plugin and assistant
  manifests and the `com.githits/githits` MCP registry entry
- `@githits/mcp`, the reusable transport-neutral MCP package

Add future independently versioned public artifacts, including an SDK, to this
document and the changelog fragment schema when their package manifests are
added. Private workspace packages do not receive changelog impact entries or
release versions.

## Changelog Fragments

Every notable user-, agent-, operator-, or public-API-visible change owns one
independent file under `changes/` following `changes/README.md`. Normal pull
requests do not edit `CHANGELOG.md`; only release preparation consolidates the
fragments into versioned release sections.

Each fragment contains:

1. YAML front matter naming every public artifact and its pending SemVer impact
   (`none`, `patch`, `minor`, or `major`).
2. One concise Markdown bullet whose category comes from the filename suffix:
   `added`, `changed`, `deprecated`, `removed`, `fixed`, or `security`.
3. User impact, compatibility, migration, or operational action, identifying
   the affected artifact when the scope is not obvious.

The bullet is the final public release note. A pull request that makes another
pending fragment wrong corrects it. `changes/README.md` has the writing rules.

Keep `none` explicit for unaffected artifacts; that is the signal that an
independent package release is not required. When another public package is
added, add it to `changes/README.md`, fragment validation, and every new
fragment so cross-package impact cannot remain implicit. The highest impact
across an artifact's fragments determines its release bump.

A fragment with non-`none` impact on multiple artifacts is atomic. Release all
of those artifacts together or leave the fragment untouched. Include all-`none`
repository and release-operation entries in the next `githits` release except
for the native-only entries described below.

Until the native GitHits client ships through npm, keep its native-only
fragments pending with `none` for both npm packages. For changes shared with a
published package, record that package's impact and describe only the behavior it
ships. Label native-only PRs `skip-changelog` to exclude them from GitHub's
generated release notes for both npm packages.

Exclude internal refactors, test-only changes, development-dependency updates,
and generated-file churn unless they materially affect behavior, security,
performance, reliability, packaging, or release operation. GitHub-generated
release notes remain useful PR-level detail, but they do not replace the curated
changelog.

## Historical Entries

Dated, versioned changelog sections are historical records. Do not rewrite,
reclassify, expand, or remove their entries after release. An omitted minor
detail, improved wording, or a later change in preferred terminology is not a
reason to edit release history.

Change a historical entry only when it contains a blatant, demonstrable factual
error, such as the wrong artifact, version, release date, shipped behavior,
compatibility statement, or migration requirement. Make the smallest correction
that restores factual accuracy. If the error could mislead current users or
operators, also add a fragment for the correction; do not silently rely on the
historical edit to communicate new guidance.

## Package Impact Rules

Use the verified changed surface, not the workspace location alone, to decide
release impact:

- Bump `githits` for CLI behavior, local auth or setup, local stdio startup,
  root package APIs, packaged plugin/assistant assets, or root runtime
  dependency changes.
- Bump `@githits/mcp` only for its public API, tool behavior, MCP guidance,
  schemas, MCP auth/error behavior, or remote-server-facing public types.
- Changes to `skills/githits-mcp/SKILL.md`, including frontmatter, change both
  the packaged CLI skill and the served `@githits/mcp` asset. Record release
  impact for both packages.
- A shared implementation change can require both bumps when it changes both
  shipped artifacts. CLI-only use of shared code does not by itself require an
  MCP bump.
- Documentation-only changes normally require no package bump. Public Agent
  Skills are also read from `main`; when their packaged behavior changes, state
  explicitly whether the next `githits` artifact must carry the same update.

### Public Agent Skill lifecycle

Behavior-dependent changes to `skills/githits-onboarding/SKILL.md` are made on
the release branch only after the corresponding CLI behavior is included. This
keeps the published `skills.sh` surface from advertising behavior that is not
yet in the released CLI. A feature branch may review the public skill for stale
or contradictory claims, but should leave it unchanged until that release
boundary is reached.

For the `githits-mcp` stable guide, exact parity is a bounded exception: when
backing stable behavior or `buildMcpQuickStart()` changes, update the backing
behavior, builder in `packages/mcp/src/mcp/instructions.ts`, and terminal guide
copy in `skills/githits-mcp/SKILL.md` in the same PR, merge that PR to `main`, and
ship it in the next applicable release cycle. This accepts the bounded
main-to-release window for `skills.sh`; it does not require a deploy-first or
two-PR flow. The local `buildLocalMcpQuickStart()` appendices are runtime-only
and stay out of the public copy. This exception does not change the separate
release-branch rule above for `githits-onboarding`.

The CLI's local install marker is outside the canonical public
`skills/githits-mcp/SKILL.md`; managed direct-init installs carry their writing
CLI version and payload checksum. Later packaged skill bytes need no new
historical hash entry to refresh those managed installs. Generic/plugin copies
remain unmarked, and unrecognized unmarked payloads are preserved. If a new
unmarked CLI release ships before this lifecycle reaches users, verify its
tarball content and add that hash to the one-time legacy bridge before
delivery. See the
[installed MCP skill lifecycle](init-guidance-and-expanded-agent-support.md#installed-mcp-skill-lifecycle).

Before assigning `none`, compare the delta against every public consumer and
package export. A fragment's impact records the conclusion; it does not replace
that review.

## Release Preparation

Release preparation and release execution have separate authorization
boundaries. A request to audit, prepare, create, cut, or release a version
authorizes the work below through opening the release PR and pushing its
preparation fixes, such as the CI-attached Claude plugin lock; it does not
authorize merging, enabling auto-merge, tagging, or publishing.

For each artifact being released:

1. Inspect the complete package-specific tag-to-HEAD delta (`vX.Y.Z` for
   `githits`, `mcp-vX.Y.Z` for `@githits/mcp`) and reconcile it with
   all files in `changes/`; fragments do not replace range review.
2. Confirm each fragment's impact matches the actual public surface, compute
   the highest pending bump for each artifact, and verify every notable entry
   states required migration or compatibility effects.
3. Bump only the affected package manifests. When `@githits/mcp` is released,
   align its workspace version in `bun.lock`. For a root release, also update
   `server.json` and run `bun run plugins:generate`. The canonical npm version
   in root `package.json` drives every plugin/assistant manifest and the native
   CLI package version in `crates/githits/Cargo.toml` and `Cargo.lock`.
   CI also verifies the resolved host version with locked Cargo metadata before
   compiling. The tools crate keeps its own version. For a root release,
   `plugins:check`, package validation (`npm pack` runs it) and CI fail until
   step 6 locks the new version; generation only warns.
4. Group each affected artifact's fragment entries by category into its own
   `## [<artifact> <version>] - YYYY-MM-DD` section. Keep separate sections for
   coordinated releases so each package tag has unambiguous notes. Exclude an
   entry from artifacts marked `none`. Include all-`none` repository entries in
   the root `githits` section when they cover work outside the standalone native
   client. Keep native-only entries pending and check that native-only PRs in the
   release range carry `skip-changelog`.
5. Delete every consumed fragment. Leave fragments unrelated to the artifacts
   being released untouched, and never partially consume a cross-artifact
   fragment. Make release-branch skill updates, such as `githits-onboarding`,
   now, then run `bun run plugins:generate` and commit the generated copies.
6. Push the branch and open the release PR. For a root `githits` release, CI
   builds the Claude plugin lock for the new version and attaches it; apply it
   as described in [Claude plugin lock](#claude-plugin-lock). An
   `@githits/mcp`-only release skips this.
7. Run `bun run plugins:check`, the release skill checklist, package
   validation, tests, build, and the smoke or agent evaluations required by the
   changed surfaces, and report the release PR with its check status.

### Claude plugin lock

The Claude plugin installs the exact `githits` release from
`plugins/claude/package-lock.json` (see
[plugin packaging](plugin-packaging.md)). The lock records the sha512 integrity
of the release tarball and of every dependency, so it is written during release
preparation, before publication, and ships in the release commit.

The tarball contains the files listed in root `package.json#files` (`dist`,
`skills`, the plugin and registry manifests, agent guidance) plus the files npm
always packs: root `package.json`, `README.md` and `LICENSE`. Any change to
them changes the tarball and needs a new lock.

CI's `Build & Checks` job checks the lock on every push. When the root version
is on npm, the lock must carry npm's integrity for it. When it is not, as on a
release PR, the job builds and packs the checkout on Linux from an LF checkout,
as the release workflow does, and the lock must carry that tarball's
integrity. On a mismatch the job fails, attaches the correct lock as the
`claude-plugin-lock` artifact and prints these commands with its run ID in the
job summary:

```bash
rm plugins/claude/package-lock.json   # gh does not overwrite files
gh run download <run-id> --name claude-plugin-lock --dir plugins/claude
bun run plugins:generate   # README states the locked dependency count
git add plugins/claude/package-lock.json plugins/claude/README.md
```

Commit the downloaded file unchanged and push. The lock commit changes only
`plugins/claude`, which is not packed, so the next run passes. A later change
to packed files, including reconciliation with `main` before merge, fails the
check again with a new lock attached; if that change alters what ships, it
also needs fresh merge approval. Never generate a release lock on Windows or
from a CRLF checkout. `bun run scripts/check-claude-plugin-lock.ts` runs the
same check locally after `bun run build`.

The Claude marketplace file on `main` installs the plugin from `main`. Between
the release merge and npm publication, the lock names a version npm does not
have yet: the plugin still loads, but installing its CLI dependency fails until
publication, and users then update the plugin to retry. Keep the window short by
publishing once the `Main` run, tag and publication approvals allow it.

The release workflow then requires the built tree to pack to the locked
integrity, publishes that tree with `--ignore-scripts` (no rebuild, `gitHead`
kept) and checks the registry copy against the lock. A mismatch stops the
release before or after upload; after upload, the version is spent and the
fix is a new patch release. `bun run scripts/verify-claude-plugin-lock.ts
registry` repeats the registry check locally.

The release-boundary tests validate fragment names, front matter, and body
shape during development, and require release sections for the versions
currently declared in both public package manifests. A version bump without a
matching changelog section must fail before release.

Preparation ends when the release PR is open and its preparation fixes, such
as the CI-attached Claude plugin lock, are pushed. Report its URL and check
status, then stop. Merge only after receiving separate,
explicit human approval given after the release PR exists and identifying that
PR. Earlier release requests do not count as merge approval, and auto-merge
must not be enabled as a substitute.

Immediately before merging, fetch `origin/main` and tags. Check that the PR
head is the reviewed commit and compare its merge base with current main.
If main advanced, inspect the intervening commits and fragments, including
changes without fragments. Reconcile the release from the last published
versions, update the PR and rerun affected checks. Do not bump the prepared
versions a second time.

If reconciliation changes what ships or any release version, summarize the
changes, report the revised PR head SHA and obtain fresh merge approval
before merging. Unrelated changes on main do not invalidate approval.
Verify the actual merge against the reviewed delta.

## Tag the tested release

Neither a merge nor a tag push starts publication. Record the approved PR's
merge commit as `SHA` and the workflow run URL on that PR. Wait for the
`Main` push run on that exact SHA to succeed. Check the actual merge tree
against the release notes and pending fragments again. If intervening work
changed the release, reconcile it through a PR and verify the resulting SHA
before asking to tag it. Never substitute the newest green commit.

The release merge also starts `Agent Evals`. Read its summary and the Braintrust
comparison with the previous release before asking to tag. Report failed
workloads and material changes in tool choice, cost or duration with the tagging
request. The evaluation is advisory and does not judge answer quality.

Obtain explicit tagging approval naming the SHA and applicable packages.
Use the full 40-character merge SHA. Fetch first and stop if fetching fails.
Check for existing tags before creating any. The read-only preparation command
verifies ancestry, the successful Main run and the package manifest at that
SHA. It stops if the remote tag already exists and prints a tag name for creation
only if the npm version lookup returns HTTP 404.
A 404 alone cannot rule out a staged upload. Resolve any prior publication
attempt before tagging.

```sh
git fetch origin main --tags
```

For an approved CLI tag only, run the push conditionally on verification.

```sh
CLI_TAG=$(bash scripts/verify-release-tag.sh githits --prepare "$SHA") &&
  git push origin "${SHA}:refs/tags/$CLI_TAG" &&
  git ls-remote --exit-code origin "refs/tags/$CLI_TAG"
```

For an approved MCP tag only, use its own manifest and tag.

```sh
MCP_TAG=$(bash scripts/verify-release-tag.sh @githits/mcp --prepare "$SHA") &&
  git push origin "${SHA}:refs/tags/$MCP_TAG" &&
  git ls-remote --exit-code origin "refs/tags/$MCP_TAG"
```

Compare the returned remote SHA to the approved SHA before publication.
If a tag exists, verify it instead of creating it again. Never force, move
or delete a release tag. Stop on any mismatch. Obtain separate publication
approval per package after verifying the tag. CLI publication includes npm,
the MCP Registry and a GitHub release. MCP publication includes npm and its
own GitHub release. Hosted MCP adoption and deployment remain separate.

## Publish the approved tag

Use the exact tag from the publication approval. Replace `X.Y.Z` with that
package's approved version, even if you are resuming in a new shell.
Dispatch from the tag so npm provenance identifies the approved commit
even if main has advanced. Tags predating these workflows cannot use this
procedure.

For CLI publication only, run the following command.

```sh
gh workflow run release.yml --ref vX.Y.Z
```

For MCP publication only, explicitly disable the default dry run.
MCP PR validation cannot publish.

```sh
gh workflow run mcp-release.yml --ref mcp-vX.Y.Z -f dry_run=false
```

Each workflow runs one dispatch at a time per tag. A repeat dispatch waits
for the active run to finish. GitHub keeps only the newest pending run for
that workflow and tag.

Check the run's `headSha` against the approved SHA. Follow publication through
the public npm version and its `gitHead`, GitHub release and, for the CLI,
the versioned MCP Registry entry. Record the links and verification on the PR.

## Documentation Changelog

Mintlify Autopilot starts changelog runs on merges to `main` that change
`CHANGELOG.md`. The integration is configured in Mintlify; GitHub release
workflows do not call it. Release preparation updates `CHANGELOG.md`, so the
release PR merge supplies the changelog change that starts the run.

## npm Publication Completion and Recovery

CI and package-release workflows default to `permissions: {}`. Agent evals
grant `contents: read` at workflow scope. CI jobs explicitly grant
`contents: read`. MCP validation also gets `actions: read` to check Main before
building on a publish dispatch. Publishing jobs grant `actions: read` to verify the Main run,
`contents: write` for GitHub releases and `id-token: write` for npm trusted
publishing and Azure login.
Third-party actions are pinned to full commit SHAs with version comments, and
these workflows install Bun 1.4.4. Dependabot's `github-actions` updates
refresh the SHA pins.

The repository rulesets `release-tag-creation` and `release-tag-immutability`
cover `v*` and `mcp-v*`. Only repository admins may create these tags. No
actor has a bypass for updates or deletions. Keep both rules active. The
`production` environment permits the `main` branch and CLI tags matching
`v[0-9]*.[0-9]*.[0-9]*`. MCP package publication does not use this environment.

Both release workflows use `scripts/publish-npm.ts` from the package's working
directory. It runs `npm publish --access public` with the existing trusted
publishing configuration, then verifies that the exact package name and version
are publicly readable from `registry.npmjs.org`. Successful upload alone does
not complete the step. The root workflow waits before MCP registry registration;
both workflows wait before creating their GitHub release.
Before installing dependencies in a publishing job,
`scripts/verify-release-tag.sh` checks the package identity and version,
the existing package tag, the checkout and the dispatch SHA. The commit
must belong to main and have a successful `Main` push run on that SHA.
The workflows never create tags. For a transient failure, verify the
original tag and rerun the original job after approval. A fix on main
cannot change the workflow or scripts on an immutable tag. If publication
requires a code fix, land it on main and prepare a new patch release.
If npm already has a version but its tag is missing, stop for provenance
recovery.

npm scans new uploads before making them available. Its
[publish-time scanning announcement](https://github.blog/changelog/2026-07-28-npm-publish-time-malware-scanning-and-dual-use-metadata/)
describes typical delays around five minutes and sometimes 15 minutes or more,
without a timing guarantee. This caused the `githits` 0.12.1 and 0.14.0 release
failures: npm accepted the uploads, but MCP registry validation still received
404 for those versions.

The shared script checks availability every 15 seconds after a 404, for at most
20 minutes after upload. Each HTTP request has a timeout of at most 15 seconds,
bounded by the remaining deadline. The check uses public metadata without npm
credentials. Unexpected HTTP statuses, transport errors, malformed metadata,
and mismatched identities fail immediately. Each workflow allows 25 minutes for
the combined upload and availability step.

Existing public versions continue to skip the upload. An immediate rerun while
scanning is pending can instead receive npm E409 with `Cannot publish over
previously staged version` for the exact version. The script recognizes that
specific response and checks availability without retrying the upload. It does
not suppress unrelated publishing errors or count a staged upload as completion.
Recognition uses the modern npm error output shipped with the pinned Node
runtime; incompatible output changes fail the release rather than silently
accepting the upload.

If the availability deadline expires, downstream publication stays stopped.
Inspect npm's package status and any maintainer notifications: a public 404
cannot distinguish pending scanning, manual review, or a blocked package. Do not
bump the version or republish repeatedly to bypass this state. Once npm makes
the version public, rerun the failed release job to finish the remaining
artifacts. A rerun that publishes registry entries or creates GitHub releases
still requires the normal explicit human authorization.

The availability deadline is an operational bound, not a promise that npm will
finish scanning within 20 minutes. Unit tests simulate pending uploads and error
states with injected HTTP, process, and clock dependencies; workflow contract
tests verify both downstream release paths depend on publication completion.

## Testing a native preview

Choose a `native-v…-pre.N` prerelease on the [Releases page](https://github.com/githits-com/githits-cli/releases).
Download the archive and its matching `.sha256` file into an empty directory.
These are test builds without publisher signatures or notarization. Checksums
detect corruption, they do not establish publisher identity.

```sh
case "$(uname -s)-$(uname -m)" in
  Linux-x86_64|Linux-aarch64) archive="githits-$(uname -m)-unknown-linux-musl.tar.gz"
         sha256sum -c "$archive.sha256" ;;
  Darwin-*) archive=githits-aarch64-apple-darwin.tar.gz
          shasum -a 256 -c "$archive.sha256" ;;
  *) false ;;
esac &&
  mkdir -p "$HOME/.local/githits-preview" &&
  tar -xzf "$archive" -C "$HOME/.local/githits-preview"
```

On macOS, browser downloads may be quarantined. After verifying the checksum
and deciding to trust the release, remove quarantine only from the extracted
executable with `xattr -d com.apple.quarantine ~/.local/githits-preview/githits`
if present. Downloads with command-line curl normally skip quarantine. The
linker's ad-hoc signature permits native execution but Keychain can prompt
again for each new build.

```sh
export PATH="$HOME/.local/githits-preview:$PATH"  # This shell only
bin="$HOME/.local/githits-preview/githits"
"$bin" --version
"$bin" pkg info npm:express
```

On Windows, run PowerShell 7 from the download directory. This selects the
native architecture even in an emulated shell.

```powershell
$cpu = switch ([System.Runtime.InteropServices.RuntimeInformation]::OSArchitecture) {
  "X64" { "x86_64" }
  "Arm64" { "aarch64" }
  default { throw "Unsupported architecture" }
}
$archive = "githits-$cpu-pc-windows-msvc.tar.gz"
$expected = ((Get-Content "$archive.sha256" -Raw) -split '\s+')[0]
if ((Get-FileHash $archive -Algorithm SHA256).Hash -ne $expected) { throw "Checksum mismatch" }
$dir = Join-Path $HOME "githits-preview"
New-Item -ItemType Directory -Force -Path $dir | Out-Null
tar.exe -xzf $archive -C $dir
if ($LASTEXITCODE) { throw "Extraction failed" }
$bin = Join-Path $dir "githits.exe"
& $bin --version
& $bin pkg info npm:express
```

The preview shares existing credentials and settings. If you need to sign in,
use the preview executable even when a recovery message suggests npm login.
Run `"$bin" login` on POSIX or `& $bin login` in PowerShell. Disable
other GitHits servers for the test session and restart the agent after
setup. For Claude Code, run this from the test project to keep the absolute
path in your local settings.

```sh
claude mcp add --scope local githits-preview -- "$bin" mcp
```

In PowerShell use the executable path stored in `$bin`.

```powershell
claude mcp add --scope local githits-preview -- $bin mcp
```

For Codex, add the following to `~/.codex/config.toml`. Replace `/path/githits`
with the absolute path printed by `"$bin" mcp` on POSIX or `& $bin mcp` in
PowerShell. Keep the single quotes so Windows backslashes stay literal.

```toml
[mcp_servers.githits-preview]
command = '/path/githits'
args = ["mcp"]
```

Report the full `--version` output, platform and reproduction steps. The
`<root>+native.N` version also appears in doctor, MCP server info and the
`X-GitHits-Client-Version` request header. Previews skip npm update checks,
cached deprecations and automatic installed skill updates. Download a newer
preview manually. Compared with TypeScript, read can lack symbol suggestions
and package vulnerability reports can lack per-artifact evidence. See the
[parity plan](../plans/rust-conversion.md#public-api-parity).

### Creating a preview

Run **Native preview** on main with **publish** unchecked for Actions artifacts
only. This dispatch can populate the dependency cache used by PR previews.
PRs compile from scratch when there is no compatible cache entry.
PRs changing the workflow, notice generator or license inputs,
setup smoke test or target table also run
these read-only checks. For each publication, obtain the repository owner's explicit approval
in the release conversation for the main commit and its tag and prerelease.
Check **publish** only for that approved dispatch. The run records the actor
and commit. It uses the workflow run number N, keeps previous previews and
never sets Latest. No npm package, registry entry or stable tag changes.
Native-only fragments stay pending until the npm cutover.

## Unsigned native package staging

See [native distribution checks](native-distribution.md) for the artifact,
platform and launch requirements shared by the build and verification jobs.

The published bunup build still ships the TypeScript CLI. For a local
rehearsal on a POSIX collection host, run
`bun scripts/stage-native-npm.ts <collected> <tarballs>` with a verified
executable at `<collected>/<triple>/bin/githits[.exe]` and its matching
`THIRD-PARTY-NOTICES.txt` and `COPYRIGHT-library.html` in each target
folder. Supply an empty output directory. The script stages outside the
workspace and packs
offline with lifecycle scripts disabled. It compares extracted file lists,
bytes and executable permissions with the staged inputs. It never publishes.

The root CLI owns `src/cli/native-targets.mjs`, the shared mapping for build
runners, platform packages and runtime selection. The staged bin comes from
`src/cli/native-launcher.mjs`. It selects the local optional package for the
running Node OS and CPU and requires an exact version match. The child
inherits arguments, streams and environment, including the private
[session handoff](config.md#request-session-identifiers).

On POSIX with terminal stdin, the terminal delivers Ctrl-C to the foreground
group. The launcher waits for the native process and propagates its exit
status or signal. Forwarding the same key again produced two deliveries in
1,495 of 3,000 Linux pseudoterminal trials and cancelled 16 subsequent
sign-in checks. With this policy a SIGINT sent only to the launcher PID with
terminal stdin does not reach the child. Supervisors can signal the group
or use SIGTERM. The launcher forwards SIGINT with piped stdin and SIGTERM
regardless of stdin. Windows continues to rely on console Ctrl-C delivery.

For example, GNU `timeout --foreground --signal=INT` with terminal stdin
sends SIGINT to the launcher PID alone. Use SIGTERM or signal the group
to stop the child too. Conversely, a foreground job can still receive a
terminal Ctrl-C with stdin redirected from a file, pipe or `/dev/null`.
The launcher keeps forwarding SIGINT in that case, so one key can still
reach the child twice. Redirected stdin cannot enter guided prompts.

Run **Unsigned native npm rehearsal** manually from the default branch with
the full 40-character commit SHA to test. The workflow checks out that SHA
with read-only access. It uses the selected revision’s `packaged` profile,
or `release` for revisions that predate it. It exports disposable build trees,
verifies the committed version and derives two successive patch versions for
the native candidate and TypeScript rollback. It never pushes these versions
or uses registry credentials.

Each build uploads its executable, third-party notices and manifest in a tar archive. The
collector validates the target set, revision, version, binary and notice hashes
before packing. It fetches the TypeScript dependencies anonymously and
checks the bytes against `bun.lock`. The `local-registry` artifact contains
the tarballs and `manifest.json` with versions, build digests and sizes.
The launch jobs serve these packages on loopback. Each install uses a
physical cache path because npm can misidentify packages beneath symlinks
and replace them during a concurrent launch.

Inspect the `launch-<triple>-<node>` reports alongside the job results.
They include process statuses and cold and warm time to MCP initialization.
The workflow exercises all approved targets with the pinned Node version,
plus the Node engine floor on Linux and Windows x64. These are unsigned
test artifacts for validating installation, upgrade and rollback.

The concurrent cold npx check starts two commands against one empty cache.
On Windows x64 with Node 20.18.1, either launch can fail with or without
an npm tar `EPERM` warning. Successful launches can also show the warning.
The report records both exit codes, whether each version matched and
whether npm logged the tar warning. A failed pair on that target is informational. Every other target
and Node version must pass the pair, and all other checks remain required.
